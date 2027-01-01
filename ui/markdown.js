import { escapeHtml } from './dom.js'

// Comments render as GitHub renders them: GFM with single newlines as line
// breaks. Text from the agent may quote untrusted files, so raw HTML shows
// as text and links or images may use only web and mail schemes.
// Without the Markdown library, comments show as plain text.
// eslint-disable-next-line no-undef
const markdown = typeof marked === 'undefined' ? null : marked
// diff2html's bundle carries highlight.js, reachable only through an instance.
// eslint-disable-next-line no-undef
const hljs = typeof Diff2HtmlUI === 'undefined' ? null : new Diff2HtmlUI(document.createElement('div')).hljs
markdown?.use({ gfm: true, breaks: true, renderer: { html: ({ text }) => escapeHtml(text) } })

const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

// Checks each URL as the browser will read it, after entity decoding, in an
// inert template where nothing loads or runs.
export function renderMarkdown(text) {
  const plain = () => escapeHtml(text).replaceAll('\n', '<br>')
  if (!markdown) return plain()
  let html
  try { html = markdown.parse(text) } catch { return plain() }
  const template = document.createElement('template')
  template.innerHTML = html
  const safe = (url) => {
    try { return SAFE_PROTOCOLS.has(new URL(url, location.href).protocol) } catch { return false }
  }
  // An image is a link to it, so nothing loads until the reviewer asks.
  for (const img of template.content.querySelectorAll('img')) {
    const label = 'Image: ' + (img.getAttribute('alt') || 'untitled')
    const src = img.getAttribute('src')
    if (!src) {
      img.replaceWith(label)
      continue
    }
    const link = document.createElement('a')
    link.href = src
    link.textContent = label
    img.replaceWith(link)
  }
  for (const a of template.content.querySelectorAll('a[href]')) {
    if (!safe(a.getAttribute('href'))) {
      a.replaceWith(...a.childNodes)
      continue
    }
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
  }
  // As on GitHub, only a fence that names its language is highlighted.
  for (const code of template.content.querySelectorAll('pre > code[class*="language-"]')) {
    const language = code.className.match(/\blanguage-(\S+)/)?.[1]
    if (!hljs || !language || !hljs.getLanguage(language)) continue
    try {
      code.innerHTML = hljs.highlight(code.textContent, { language, ignoreIllegals: true }).value
    } catch {}
  }
  return template.innerHTML
}
