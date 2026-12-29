import { asAction, actionText, coordinatedActions, hasAction, isName, missingSpeaker, unassigned, type Action } from './actions.ts'
import { multipleDeadlines, normalizeDates } from './dates.ts'
import { extractLinks, withoutBullet } from './source.ts'
import { speechSentences } from './speech.ts'
import type { Change } from './corrections.ts'
import type { ItemKind, ReviewItem, Source } from './types.ts'

export interface Statement {
  item: ReviewItem
  topic: string
  action?: Action
  declinedBy?: string
  changes?: Change[]
  mode?: 'suggestion' | 'uncertain' | 'unassigned' | 'declined' | 'unknown'
}

function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

// ASR often drops the last full stop of a segment. Normalise only the
// outgoing sentence so that duplicates merge while their quotes stay verbatim.
function declarative(text: string) {
  return capitalize(text).replace(/[.!…,;:]+$/u, '') + '.'
}

function brief(text: string) {
  return text.length > 160 ? text.slice(0, 159).trimEnd() + '…' : text
}

const proposal = /(?:^|\s)(?:предлага(?:ю|ем|л[аи]?)|предложил[аи]?|хочу|вдруг|хотим|может(?: быть)?|давайте|наверное|вероятно|возможно|попробую|постараюсь|хотел[аи]? бы|хорошо бы|если|пусть|вроде|надо бы|кажется|идея|планирую|думаю)(?=[,.?!:\s]|$)/iu
const refusal = /(?:^|\s)(?:не (?:соглас|обеща|буду|могу|готов|смог|смож|успе|подтвержд|получится|возьму|беру|уверен|планирую|получил|договорил|решил|согласован)|под вопросом|отказал|отменя|отмене|отменё|пока нет|пока рано|вряд ли)/iu
const commitment = /^(?:решили|решено|решение|согласовали|утвердили|договорились|постановили|зафиксировали|выбрали)(?=[\s:,.!–—-]|$)/iu
const collective = /(?:^|\s)(?:запускаем|пускаем|публикуем|переходим|начинаем|оставляем|выбираем|переносим|выпускаем|продолжаем|фиксируем|закрываем|открываем|откладываем|отменяем|используем|проводим|принимаем|утверждаем|рисуем|печатаем|отправляем)(?=[.!?,\s]|$)/iu
const needed = /^(?:ещ[её] |также |нам )*(?:нужно|надо|требуется|необходимо|осталось|задача[: ]+)\s*(.+?)(?:[.!?]+\s*.*)?$/iu
const workCue = /(?:задач|нужн|срок|обеща|до [0-9]|[0-9]:[0-9]|надо|готов|план|поручи|соглас|догов|ответств|провер|завтра|сегодня|[0-9] [а-яё]{3,8}|дедлайн|решил|сдела|отправ|присла|подготов|возьм|до конц|взять|\s[–—-]\s)/iu
const uncertainOwner = /^(.{1,160}?)\s+[-–—]\s+(.+?)\s*\?$/u
const briefInvitation = /^(?:@?[\p{L}’-]+,\s*)?(?:сможешь|сможете|возьм[её]шь|возьм[её]те)\?$/iu

function classify(text: string, source: Source, section: ItemKind | undefined, id: string, links: string[]): Statement {
  text = text.replace(/^(?:(?:отлично|хорошо|ладно|да|ок(?:ей)?|конечно|тогда|договорились|супер)[,!]?[ ]+)+(?=я |мы )/iu, '')
    .replace(/^(?:на (?:созвоне|встрече|совещании|планёрке|планерке)|в итоге|в результате) (?=договорились|решили|согласовали)/iu, '')
  const clean = text.replace(/[.!?…,;:]+$/u, '').trim()
  function make(kind: ItemKind, value: string, topic = clean, mode?: Statement['mode']): Statement {
    return { item: { id, kind, text: value, links, sources: [source] }, topic, mode }
  }
  const question = text.includes('?') || section === 'question'
  const tentative = proposal.test(text) || /^предложени[ея][: ]/iu.test(text)
  const ambiguous = uncertainOwner.exec(text)
  if (ambiguous && (isName(ambiguous[2]) || isName(ambiguous[1]))) {
    const topic = isName(ambiguous[2]) ? ambiguous[1] : ambiguous[2]
    return make('question', 'Что нужно сделать по теме «' + topic + '» и кто возьмёт задачу?', topic, 'uncertain')
  }
  const request = needed.exec(text)
  if (request && !multipleDeadlines(clean) && !tentativePrefix(request[1]) && !refusal.test(request[1])) {
    return make('question', unassigned(request[1]), request[1], 'unassigned')
  }
  if (refusal.test(text)) {
    const refusal = make('question', 'Что нужно уточнить по ответу «' + brief(clean) + '»?', clean, 'declined')
    refusal.declinedBy = source.speaker ?? clean.split(' не ')[0]
    return refusal
  }
  if (question || tentative) {
    const suggestion = tentative || /(?:возьм[её]т|сможет|будет делать|отвечает за)/iu.test(text)
    const proposalText = clean.replace(/^(?:предлагаю|предлагаем|давайте) /iu, '')
    const value = question ? clean + '?' : proposalText !== clean ? capitalize(proposalText) + '?' : 'Обсудим предложение «' + brief(clean) + '»?'
    return make('question', value, clean, suggestion ? 'suggestion' : undefined)
  }
  const accepted = commitment.test(text) || /^не (?:запускаем|публикуем|переходим|начинаем|переносим|выпускаем|закрываем|открываем|используем|проводим|утверждаем)(?=\s|$)/iu.test(text)
  if (accepted || section === 'decision' || collective.test(text) && !/(?:^|\s)(?:не|нельзя|бы|ли|или)(?=\s|$)/iu.test(text)) {
    const decision = text.replace(/^(?:решение|решили|решено|договорились)[.:,!–—-]\s*(?:что )?/iu, '').trim()
    return make('decision', declarative(decision || clean))
  }
  if (!/(?:^|\s)(?:не|нет|без|ли|или|бы|можно)(?=\s|$)/iu.test(text)) {
    const action = asAction(clean, source, section === 'task')
    if (action) return { ...make('task', actionText(action), action.object), action }
    if (!source.speaker) {
      const question = missingSpeaker(clean)
      if (question) return make('question', question, clean, 'unassigned')
    }
    if (section === 'task' || /^[а-яё]+ть(?:ся)?\s+/iu.test(clean)) {
      return make('question', unassigned(clean), clean, 'unassigned')
    }
  }
  const unknown = make('question', 'Что уточнить по записи «' + brief(clean || text || 'Ссылка') + '»?', clean, 'unknown')
  if (!links.length && !workCue.test(clean) && !hasAction(clean)) unknown.item.excludedByDefault = true
  return unknown
}

function tentativePrefix(value: string) {
  return /^(?:бы|ли|не)\s/iu.test(value)
}

function heading(value: string): ItemKind | undefined {
  if (/^(?:открытые вопросы|вопросы|уточнить|нужно уточнить)[:.]?$/iu.test(value)) return 'question'
  if (/^(?:решения|решили|договорились|что решили|итоговые решения)[:.]?$/iu.test(value)) return 'decision'
  if (/^(?:задачи|поручения|что делаем|сделать)[:.]?$/iu.test(value)) return 'task'
}

const filler = /^(?:ну|мм+|ага|хм+|то есть|ясно|отлично|супер|ну да|нормально|принял[аи]?|пока всем|всем пока|всем спасибо|привет(?: всем)?|всем привет|добрый вечер|здравствуйте|доброе утро|добрый день|спасибо(?: всем)?|да|нет|угу|пока|ок(?:ей)?|понятно|хорошо|ладно|принято|заметки|расшифровка|переписка|итоги встречи|слышно|меня слышно|как слышно|все на месте|всем видно)[.!,:? ]*$/iu

export function statements(sources: Source[], date?: string) {
  const result: Statement[] = []
  let section: ItemKind | undefined
  let material = -1
  for (const source of sources) {
    if (source.material !== material || source.at) section = undefined
    material = source.material
    const { body, links } = extractLinks(withoutBullet(source.text))
    const label = heading(body)
    if (label && !source.speaker) {
      section = label
      continue
    }
    const last = result.at(-1)?.item
    if (!body && links.length && last?.sources[0].material === material) {
      last.links = [...new Set([...last.links, ...links])]
      last.sources.push(source)
      continue
    }
    // A URL never enters a date/verb matcher. A cue such as “Договорились.”
    // belongs to the assertion following it, even with separate punctuation.
    const sentences = (source.at && !source.speaker && body
      ? speechSentences(body).map(sentence => normalizeDates(sentence, date))
      : normalizeDates(body, date).split(/;\s+|(?<=[.!?])\s+(?=[А-ЯЁA-Z0-9])/u))
      .flatMap(sentence => sentence.split(/,\s+но\s+(?=(?:пока )?не [а-яё]+ем(?:[.!?,\s]|$))/iu))
    for (let n = 0; n < sentences.length; n++) {
      let sentence = sentences[n]
      if (/^(?:стоп|нет)[.!]$/iu.test(sentence) && sentences[n + 1] &&
          /(?:^|\s)(?:не|к|до|в|отменяем)\s/iu.test(sentences[n + 1])) {
        sentence = sentence.slice(0, -1) + ', ' + sentences[++n]
      }
      if (!links.length && (!sentence || filler.test(sentence))) continue
      if (/^(?:решили|договорились|решено|утвердили|согласовали)[.!]$/iu.test(sentence) && sentences[n + 1]) {
        sentence += ' ' + sentences[++n]
      }
      const previous = result.at(-1)
      if (previous?.item.kind === 'decision' && previous.item.sources[0] === source &&
          /(?:дат[ау] .{0,15}открыт|позже|дата .{0,10}(?:не определена|неизвестна)|отложил|отдельно)/iu.test(sentence) && !sentence.includes('?')) {
        previous.item.text += ' ' + declarative(sentence)
        continue
      }
      const id = 'm' + material + '-l' + source.line + '-s' + n
      const next = classify(sentence, source, section, id, n + 1 === sentences.length ? links : [])
      if (next.action) {
        const parts = coordinatedActions(sentence, source, section === 'task')
        if (parts.length && parts.every(part => !multipleDeadlines(actionText(part)))) {
          parts.forEach((action, part) => result.push({
            action, topic: action.object, item: { ...next.item, id: id + '-' + part,
              text: actionText(action), links: part + 1 === parts.length ? next.item.links : [] },
          }))
          continue
        }
        if (multipleDeadlines(sentence)) {
          // A compound deadline could be a range, an alternative or a correction.
          // Keep the original order and avoid assigning an arbitrary time.
          next.action = undefined
          next.item.kind = 'question'
          next.item.text = 'Какие сроки верны для записи «' + brief(sentence) + '»?'
        }
      }
      if (previous?.action && next.mode === 'declined' && previous.action.owner === source.speaker &&
          previous.item.sources[0].material === material && source.line - previous.item.sources[0].line <= 1 &&
          /^(?:я )?(?:пока )?не (?:смогу|успею|обещаю|готов[а]?|буду|могу)(?:$|[.,!])/iu.test(next.topic)) {
        const { verb, object } = previous.action
        previous.item.kind = 'question'
        previous.item.text = verb ? unassigned(verb.infinitive + ' ' + object) : 'Кто возьмёт задачу «' + object + '» и к какому сроку?'
        previous.item.sources = [...new Set([...previous.item.sources, source])]
        previous.item.links = [...new Set([...previous.item.links, ...next.item.links])]
        previous.declinedBy = previous.action.owner
        previous.action = undefined
        previous.mode = 'unassigned'
      } else if (previous && previous.item.sources[0].material === material && previous.item.kind === 'question' &&
        (next.mode === 'declined' && ['unassigned', 'uncertain', 'suggestion'].includes(previous.mode ?? '') ||
         previous.mode === 'unassigned' && (briefInvitation.test(sentence) ||
           next.mode === 'suggestion' && /(?:возьм[её]т|сможет|может)/iu.test(sentence)))) {
        if (next.declinedBy) previous.declinedBy = next.declinedBy
        if (!previous.item.sources.includes(source)) previous.item.sources.push(source)
        previous.item.links = [...new Set([...previous.item.links, ...next.item.links])]
      } else {
        result.push(next)
      }
    }
  }
  return result
}
