import { deadline, type Deadline } from './dates.ts'
import type { Source } from './types.ts'

// Explicit forms avoid turning a third-person suggestion into a first-person promise.
const forms = [
  'подготовлю подготовит подготовить', 'проверю проверит проверить',
  'напишу напишет написать', 'отправлю отправит отправить',
  'сделаю сделает сделать', 'соберу соберёт собрать', 'пришлю пришлёт прислать',
  'согласую согласует согласовать', 'обновлю обновит обновить',
  'исправлю исправит исправить', 'добавлю добавит добавить',
  'закончу закончит закончить', 'покажу покажет показать', 'передам передаст передать',
  'создам создаст создать', 'выложу выложит выложить', 'оформлю оформит оформить',
  'протестирую протестирует протестировать', 'приготовлю приготовит приготовить',
  'запущу запустит запустить', 'вышлю вышлет выслать', 'посмотрю посмотрит посмотреть',
  'позвоню позвонит позвонить', 'свяжусь свяжется связаться',
  'уточню уточнит уточнить', 'закажу закажет заказать', 'доделаю доделает доделать',
  'открою откроет открыть', 'закрою закроет закрыть', 'разошлю разошлёт разослать',
  'подпишу подпишет подписать', 'перенесу перенесёт перенести', 'проведу проведёт провести',
  'нарисую нарисует нарисовать', 'принесу принесёт принести', 'дам даст дать',
  'загружу загрузит загрузить', 'выгружу выгрузит выгрузить', 'поправлю поправит поправить',
  'разберу разберёт разобрать', 'настрою настроит настроить', 'опубликую опубликует опубликовать',
  'заменю заменит заменить', 'обсужу обсудит обсудить', 'составлю составит составить',
  'договорюсь договорится договориться', 'отвечу ответит ответить', 'сверстаю сверстает сверстать',
  'оплачу оплатит оплатить', 'внесу внесёт внести', 'заберу заберёт забрать',
  'возьму возьмёт взять', 'выпущу выпустит выпустить', 'заполню заполнит заполнить',
  'поставлю поставит поставить', 'решу решит решить', 'посчитаю посчитает посчитать',
  'верну вернёт вернуть', 'сдам сдаст сдать', 'разработаю разработает разработать',
  'размещу разместит разместить', 'скину скинет скинуть', 'сброшу сбросит сбросить',
  'займусь займётся заняться', 'зафиксирую зафиксирует зафиксировать', 'беру берёт брать',
  'соберусь соберётся собраться', 'свяжу свяжет связать',
  'зарегистрирую зарегистрирует зарегистрировать', 'поменяю поменяет поменять',
  'распечатаю распечатает распечатать', 'забронирую забронирует забронировать',
  'запланирую запланирует запланировать', 'прототипирую прототипирует прототипировать',
  'запишу запишет записать', 'встречусь встретится встретиться', 'приду придёт прийти',
  'приглашу пригласит пригласить', 'презентую презентует презентовать',
  'напечатаю напечатает напечатать', 'отменю отменит отменить',
]

type Verb = { third: string; infinitive: string; firstPerson: boolean }
const verbs = new Map<string, Verb>()
for (const entry of forms) {
  const words = entry.split(' ')
  words.forEach((word, index) => {
    verbs.set(word.replaceAll('ё', 'е'), { third: words[1], infinitive: words[2], firstPerson: index === 0 })
  })
}

export interface Action extends Deadline {
  owner: string
  verb?: Verb
  object: string
}

const title = /^(?:@[\p{L}\d._-]+|\p{Lu}[\p{L}’-]{1,39}(?: \p{Lu}[\p{L}’-]{1,39}){0,2})$/u
const reserved = /^(?:мы|они|вы|я|он|она|ты|это|давайте|все|всё|кто|когда|может|если|нужно|надо|возможно|наверное|потом|тогда|пусть|команда|пока|также|ещё|еще|я бы|пожалуйста|задача|письмо|форм[ау]|запуск|отч[её]т|срок|обсудить|открыть|закрыть|проверить|решили|сделать|важно|приглашение|презентация|встреча|заявка|сч[её]т|проект|заказ|макет|доклад|договор|страница|сайт|задачи|результат|дата|протокол|документ|проверка|подготовка|отправка)$/iu

export function isName(text: string) {
  const adverb = /^(?:вчера|завтра|сегодня|послезавтра|как|уже|тут|сам|сейчас|здесь|сразу|скоро|наконец|позже|сначала|затем|точно|обязательно|наверняка|очевидно|наверно|просто|где|что|вообще|почему|снова|всё-таки|дальше|опять)$/iu
  return title.test(text) && !reserved.test(text) && !adverb.test(text)
}

export function verbFor(word: string) {
  return verbs.get(word.toLowerCase().replaceAll('ё', 'е'))
}

export function missingSpeaker(text: string) {
  // Anonymous recordings are never attributed to a previous speaker. The date
  // can come before or after the predicate (“Я завтра отправлю договор”).
  const { body } = deadline(text)
  const match = /^(я )?([а-яё]+) (.+)$/iu.exec(body)
  if (match && (verbFor(match[2])?.firstPerson || !match[1] && thirdPerson(match[2]))) {
    return unassigned(text.replace(/(^|\s)я /iu, '$1'))
  }
}

export function thirdPerson(word: string) {
  const verb = verbFor(word)
  return Boolean(verb && !verb.firstPerson && word.toLowerCase() !== verb.infinitive)
}

export function hasAction(text: string) {
  return text.split(' ').some(word => verbFor(word))
}

export function asAction(text: string, source: Source, assignmentList = false): Action | undefined {
  const { body, ...due } = deadline(text.replace(/[.!]+$/u, ''))
  const trimmed = body.replace(/^[-–—,: ]+|[-–—,: ]+$/gu, '').trim()
  const dash = /^(.{1,100}?)\s+[-–—]\s+(.+)$/u.exec(trimmed)
  let owner = ''
  let action = trimmed
  if (dash && isName(dash[1]) !== isName(dash[2])) {
    const ownerFirst = isName(dash[1])
    owner = dash[ownerFirst ? 1 : 2]
    action = dash[ownerFirst ? 2 : 1]
  }
  if (assignmentList && source.speaker) owner = source.speaker
  const parts = action.split(' ')
  if (/^я$/iu.test(parts[0])) {
    if (!source.speaker || !verbFor(parts[1] ?? '')?.firstPerson) return
    parts.shift()
  }
  if (!verbFor(parts[0]) && !owner) {
    // Third-person named assignments are different from a speaker mentioning a task.
    const start = parts.slice(1, 4).findIndex(thirdPerson)
    if (start === -1) return
    owner = parts.splice(0, start + 1).join(' ')
    if (source.at && !source.speaker) owner = owner.charAt(0).toUpperCase() + owner.slice(1)
    if (!isName(owner)) return
  }
  const verb = verbFor(parts[0])
  if (verb) {
    if (verb.firstPerson && source.speaker) owner = source.speaker
    const object = parts.slice(1).join(' ')
    if (owner && (object || due.day || due.time)) return { owner, verb, object, ...due }
  } else if (owner && action && (assignmentList || due.day || due.time)) {
    return { owner, object: action, ...due }
  }
}

// A deadline is local to its clause. Inherit the person only for a coordinated
// verb with the same grammatical subject, never for a new speaker.
export function coordinatedActions(text: string, source: Source, assignmentList: boolean): Action[] {
  const clauses = text.split(/(?:,? и(?: затем| потом)? |, (?:а |затем |потом )?)/iu)
  if (clauses.length < 2) return []
  const first = asAction(clauses[0], source, assignmentList)
  if (!first?.verb) return []
  const actions = [first]
  for (const clause of clauses.slice(1)) {
    const firstWord = clause.split(' ', 1)[0]
    const hasSubject = !verbFor(firstWord)
    const expanded = hasSubject || verbFor(firstWord)?.firstPerson ? clause : first.owner + ' ' + clause
    const action = asAction(expanded, source, assignmentList)
    if (!action?.verb) return []
    if (/^(?:его|е[её]|их)$/iu.test(action.object) && first.object) action.object = first.object
    actions.push(action)
  }
  return actions
}

export function actionText(action: Action) {
  const { owner, verb, object, day, time, preposition } = action
  return [owner, verb?.third ?? '—', object, time && preposition + ' ' + time, day].filter(Boolean).join(' ') + '.'
}

export function timeQuestion(action: Action, differentDays: boolean) {
  const when = differentDays ? 'к какому сроку' : 'к какому часу'
  if (action.verb) return [action.owner + ',', when, 'сможешь', action.verb.infinitive, action.object].filter(Boolean).join(' ') + '?'
  return action.owner + ', ' + when + ' будет готов результат по задаче «' + action.object + '»?'
}

export function unassigned(body: string) {
  const { body: work, ...due } = deadline(body.replace(/[.!?]+$/u, ''))
  const [first, ...rest] = work.split(' ')
  const verb = verbFor(first)
  const action = [verb?.third ?? first, ...rest].join(' ')
  const when = [due.time && due.preposition + ' ' + due.time, due.day].filter(Boolean).join(' ')
  const question = verb ? 'Кто ' + action : 'Кто возьмёт задачу «' + work + '»'
  return question + (when ? ' ' + when : ' и к какому сроку') + '?'
}
