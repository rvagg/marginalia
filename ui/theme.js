/**
 * Follows the system's theme until the reviewer picks one, which the browser remembers.
 * @param {HTMLElement} toggle
 * @param {{ light: HTMLLinkElement, dark: HTMLLinkElement }} codeStyles each theme's colours for code
 */
export function createTheme(toggle, codeStyles) {
  function applyTheme(dark) {
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light')
    toggle.textContent = dark ? '\u2600' : '\u263E'
    toggle.title = dark ? 'Switch to light mode' : 'Switch to dark mode'
    codeStyles.light.disabled = dark
    codeStyles.dark.disabled = !dark
  }

  const savedTheme = localStorage.getItem('marginalia-theme')
  applyTheme(savedTheme === 'dark' || (!savedTheme && window.matchMedia('(prefers-color-scheme: dark)').matches))

  toggle.addEventListener('click', () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark'
    applyTheme(!isDark)
    localStorage.setItem('marginalia-theme', !isDark ? 'dark' : 'light')
  })
}
