export function checkedSuggestion(original: string, raw: string, question: boolean): string | undefined {
  const clean = raw.replace(/\s*\[end of text\]\s*$/u, '').trim()
    .replace(/^«(.+)»$/u, '$1').replace(/^"(.+)"$/u, '$1')
    .replace(/^“(.+)”$/u, '$1').replace(/^„(.+)“$/u, '$1').trim()
  if (!clean || clean.length >= original.trim().length || /[\r\n<>]/u.test(clean)) return
  if (question !== clean.endsWith('?')) return
  const details = (value: string) => value.match(/https?:\/\/[^\s]+|\d+(?:[.:/-]\d+)*|@[\p{L}\d_]+/gu) ?? []
  if (JSON.stringify(details(original)) !== JSON.stringify(details(clean))) return
  const negation = /(?:^|\s)(?:не|нет|нельзя|без|никто|никогда)(?=\s|$|[.,?!])/iu
  if (negation.test(original) !== negation.test(clean)) return
  const words = (value: string): string[] => value.toLocaleLowerCase('ru').match(/[\p{L}’-]+/gu) ?? []
  const before = words(original)
  const after = words(clean)
  if (!before.length || !after.length) return
  // A new proper noun or dropped initial subject can change who is responsible.
  const names = clean.match(/\p{Lu}[\p{L}’-]+/gu) ?? []
  if (names.some(name => !before.includes(name.toLocaleLowerCase('ru')))) return
  if (!question && /^\p{Lu}/u.test(original) && !after.includes(before[0])) return
  const dates = /^(?:вчера|сегодня|завтра|послезавтра|января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря|понедельник[ау]?|вторник[ау]?|сред[ауые]|четверг[ау]?|пятниц[ауые]|суббот[ауые]|воскресень[еюя])$/u
  if (before.filter(w => dates.test(w)).join() !== after.filter(w => dates.test(w)).join()) return
  return clean
}
