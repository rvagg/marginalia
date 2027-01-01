export function escapeHtml(str) {
  const div = document.createElement('div')
  div.textContent = str
  return div.innerHTML
}

/** A button that shows only an icon, named by its title. Its clicks go no further. */
export function iconButton(className, icon, title, onClick) {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'mg-icon-btn ' + className
  btn.innerHTML = icon
  btn.title = title
  btn.setAttribute('aria-label', title)
  btn.addEventListener('click', (e) => {
    e.stopPropagation()
    onClick()
  })
  return btn
}

/** A button with an icon and a name, which goes in its span. */
export function nameButton(className, icon, onClick) {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = className
  btn.innerHTML = `${icon}<span></span>`
  btn.addEventListener('click', onClick)
  return btn
}

export function copyToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(text)
  }
  // Fallback for non-secure contexts (e.g. HTTP over IP)
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.select()
  document.execCommand('copy')
  document.body.removeChild(textarea)
  return Promise.resolve()
}
