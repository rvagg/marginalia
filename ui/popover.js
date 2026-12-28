/** Hangs a popover from the button that opens it, within the window. */
export function hangFrom(button, popover) {
  popover.addEventListener('toggle', (e) => {
    if (e.newState !== 'open') return
    const { left, bottom } = button.getBoundingClientRect()
    popover.style.top = `${bottom + 4}px`
    popover.style.left = `${Math.max(8, Math.min(left, innerWidth - popover.offsetWidth - 8))}px`
  })
}
