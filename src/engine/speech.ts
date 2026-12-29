import { hasAction, isName, thirdPerson } from './actions.ts'

// Only for unlabelled timestamped speech. Keep the Source intact for review.
// A segment may contain several turns, with missing punctuation or capitalisation.
const lead = /^(?:(?:ну|угу|а[гх]а|итак|так|вот|значит|в общем|в общем-то|короче|коллеги|ребята|друзья|отлично|окей|хорошо|да|ладно|всем привет|добрый день|всем спасибо|спасибо)[,:!\s]+)+/iu
const housekeeping = [
  /^(?:как |вам |у нас |вс[её] |меня |всем |и |на |вы |связи |нормально )*(?:видно|слышно|слышите|видите|на связи)(?: и (?:видно|слышно))?(?: меня| экран| всем)?$/iu,
  /^\[?(?:тишина|музыка|шум|смех|аплодисменты|неразборчиво)\]?$/iu,
  /^(?:э+|м+|а+|у+|ну|да|так|вот|ладно|окей|ага|хорошо|отлично|спасибо|всем|коллеги|друзья|привет|до свидания|пока)(?:[\s,]+(?:да|ну|так|вот|спасибо|всем|пока|коллеги))*$/iu,
  /^(?:[а-яё-]{2,18},? )?всем привет$/iu,
  /^(?:давайте |можно |ну что,? )?(?:начн[её]м|начать|поехали|начинаем|приступим|завершать|закончим|перейд[её]м к делу)$/iu,
  /^(?:теперь )?вс[её],? (?:можно расходиться|на этом|спасибо всем)$/iu,
]

function isNoise(text: string) {
  if (text.length > 150) return false
  const body = text.replace(/[.?!…, ]+$/u, '')
  return !body || housekeeping.some(pattern => pattern.test(body))
}

const confirmed = /^(?:решили|решено|договорились|утвердили|согласовали|зафиксировали|выбрали|переносим|запускаем|начинаем|проводим|открываем|закрываем)(?:[\s.:,]|$)/iu
const question = /^(?:кто|когда|где|зачем|почему|кому|кого|какие|какой|какая|какую|какого|какое|каким|как|сколько|что делать|что будем|к какому|до какого|во сколько|на когда|смогу ли|решили ли|договорились ли|будем ли|можно ли|получится ли|нужно ли|надо ли|есть ли|нужен ли)(?=\s|$)/iu
const doubt = /(?:^|\s)(?:не|вряд|пока|ли|или|бы|может|если|думаю|предлагаю|мог|попросить|попросим|спросить|уточнить|обсудить|узнать|выяснить|проверить|определить)(?:$|[\s,])/iu

function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function startsAction(words: string[], i: number) {
  const subject = words[i]
  let verb = words[i + 1]
  if (/^(сегодня|завтра|послезавтра)$/iu.test(verb)) verb = words[i + 2]
  if (!verb || !subject) return false
  if (/^я$/iu.test(subject)) return hasAction(verb)
  // “Кто проверит” / “завтра пришлёт” must never acquire a fictitious owner.
  return thirdPerson(verb) && isName(capitalize(subject))
}

function segment(text: string): string[] {
  const words = text.split(' ')
  if (words.length < 5 || !(confirmed.test(text) || startsAction(words, 0))) return [text]
  const parts: string[] = []
  let start = 0
  for (let i = 3; i < words.length - 1; i++) {
    if (i - start < 3) continue
    const nextQuestion = /^(?:кто|когда|где|кому|зачем)$/iu.test(words[i])
    if (nextQuestion && /^(?:когда|где)$/iu.test(words[i]) && /,$/u.test(words[i - 1])) continue
    if (!nextQuestion && !startsAction(words, i)) continue
    const end = /^(?:а|и)$/iu.test(words[i - 1]) ? i - 1 : i
    const prior = words.slice(start, end).join(' ').replace(/[,.:]+$/u, '')
    // Don't detach a name from a condition or from indirect speech.
    if (doubt.test(prior) || /(?:^|\s)(?:что|чтобы|как|ли|для|с|в|у|к|от|по|тем|те|тех|того|тот|тому)$/iu.test(prior)) break
    parts.push(prior)
    start = i
    if (nextQuestion) break
  }
  parts.push(words.slice(start).join(' '))
  return parts
}

export function speechSentences(text: string) {
  const result: string[] = []
  for (const raw of text.split(/(?<=[.!?…;])\s+/u)) {
    const body = raw.replace(lead, '').trim()
      .replace(/^(?:мы (?:с вами )?(?:сегодня )?|сегодня мы |давайте подвед[её]м итоги[, ]+)(?=решили|договорились|утвердили|согласовали|зафиксировали)/iu, '')
      .replace(/^(?:(?:остался )?открытый вопрос|вопрос|не знаю|пока неясно|пока неизвестно|пока непонятно)[: ,]+(?=кто|когда|как|кому|какой|где)/iu, '')
    if (isNoise(body)) continue
    for (let phrase of segment(body)) {
      if (/(?:решим|обсудим|согласуем|выберем|уточним) позже/iu.test(phrase)) {
        phrase = phrase.replace(/, когда (?=.+(?:решим|обсудим|согласуем|выберем|уточним) позже)/iu, '. Когда ')
      }
      phrase = phrase.replace(/^(?:а|и) (?=кто|когда|как|кому|какой|где)/iu, '')
      if ((question.test(phrase) || /^(?:[а-яё-]+[, ]+)?(?:сможешь|сможете|возьм[её]шь|получится) /iu.test(phrase)) &&
          !/(?:позже|решим отдельно)/iu.test(phrase)) {
        phrase = phrase.replace(/[.!?;…]+$/u, '') + '?'
      }
      result.push(capitalize(phrase))
    }
  }
  return result
}
