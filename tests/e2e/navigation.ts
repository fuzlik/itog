import { expect, type Page } from '@playwright/test'

export const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: true })
export const material = (page: Page, n: number) => page.getByLabel('Материал ' + n, { exact: true })
export const message = (page: Page) => page.getByRole('region', { name: 'Текст сообщения' })

export async function openMaterials(page: Page) {
  await button(page, 'Вставить текст').click()
  await expect(material(page, 1)).toBeVisible()
}

export async function showPanel(page: Page, name: 'Протокол' | 'Расшифровка' | 'Для чата') {
  const control = button(page, name)
  await control.click()
  await expect(control).toHaveAttribute('aria-pressed', 'true')
}

// Verify native paste in a different document, without replacing the clipboard API.
export async function pasteOutside(page: Page) {
  await showPanel(page, 'Для чата')
  const expected = await message(page).innerText()
  await button(page, 'Скопировать').click()
  await expect(button(page, 'Скопировано')).toBeVisible()
  const editor = await page.context().newPage()
  try {
    await editor.setContent('<textarea aria-label="Редактор"></textarea>')
    const field = editor.getByRole('textbox')
    await field.focus()
    await field.press('ControlOrMeta+v')
    await expect(field).toHaveValue(expected)
    return await field.inputValue()
  } finally {
    await editor.close()
    await page.bringToFront()
  }
}
