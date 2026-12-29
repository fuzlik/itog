import { expect, test, type Page } from '@playwright/test'
import { button, showPanel } from './navigation.ts'

async function alignedTab(page: Page) {
  return page.locator('.rv-toolbar').evaluate(bar => {
    const active = bar.querySelector<HTMLElement>('[aria-pressed=true]')!
    const pill = getComputedStyle(bar, '::before')
    return Math.abs(new DOMMatrix(pill.transform).m41 - active.offsetLeft) < 1 &&
      Math.abs(parseFloat(pill.width) - active.offsetWidth) < 1
  })
}

test('Свет на главной реагирует на мышь и останавливается после изменения системной настройки', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  const prism = page.locator('.prism')
  const widths = () => prism.evaluate(layer => Array.from(layer.querySelectorAll('img'), image => image.naturalWidth))
  await expect.poll(widths).toEqual([1600, 1600])
  await expect(prism).toHaveCSS('animation-name', 'arc')
  await page.mouse.move(70, 180)
  const tilt = () => prism.evaluate(el => getComputedStyle(el).getPropertyValue('--tilt'))
  await expect.poll(tilt).toContain('translate3d')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect.poll(tilt).toBe('')
  await expect(prism).toHaveCSS('animation-name', 'none')
  await expect(prism).toHaveCSS('transform', 'none')
  await page.setViewportSize({ width: 390, height: 800 })
  await expect.poll(widths).toEqual([840, 840])
})

test('После быстрых переходов и изменения размера подсветка совпадает с текущей вкладкой', async ({ page }) => {
  await page.goto('/')
  await button(page, 'Открыть пример').click()
  await page.locator('.rv-stamp').first().click()
  await expect(page.getByRole('blockquote').first()).toBeVisible()
  await page.locator('.rv-stamp').first().click()
  await expect(page.getByRole('blockquote')).toHaveCount(0)
  await expect(page.locator('.rv-disclosure').first()).toHaveCSS('height', '0px')
  await showPanel(page, 'Расшифровка')
  await showPanel(page, 'Протокол')
  await showPanel(page, 'Для чата')
  await expect.poll(() => alignedTab(page)).toBe(true)
  await page.setViewportSize({ width: 384, height: 760 })
  await expect.poll(() => alignedTab(page)).toBe(true)
  await expect(page.getByRole('region', { name: 'Текст сообщения' })).toBeVisible()
})

test('Уменьшение движения сохраняет смену темы, раскрытие и переключение без анимации', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
  await page.goto('/')
  await button(page, 'Тёмная тема').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('html')).not.toHaveAttribute('data-motion')
  await button(page, 'Открыть пример').click()
  await page.locator('.rv-stamp').first().click()
  await expect(page.getByRole('blockquote').first()).toBeVisible()
  await showPanel(page, 'Расшифровка')
  expect(await alignedTab(page)).toBe(true)
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0)
})
