// Small, shared animations. Everything here uses the Web Animations API and only
// touches opacity, transform, and the height of one list while it opens or closes.
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const EASE = 'cubic-bezier(.2, .7, .3, 1)'
const FAST = 150

export const canAnimate = () => !reduced.matches

function play(node, keyframes, duration = FAST) {
  if (!canAnimate()) return Promise.resolve()
  return node.animate(keyframes, { duration, easing: EASE, fill: 'backwards' }).finished.catch(() => {})
}

// A finished leave() keeps holding its node invisible, so drop it before animating again.
function reset(node) {
  for (const animation of node.getAnimations?.() ?? []) animation.cancel()
}

// Fades a node in while it slides a few pixels.
export function enter(node, y = 6, duration = FAST) {
  reset(node)
  return play(node, [{ opacity: 0, transform: `translateY(${y}px)` }, { opacity: 1, transform: 'none' }], duration)
}

// Fades a node out while it slides away. The caller hides it afterwards.
export function leave(node, y = 6, duration = FAST) {
  if (!canAnimate()) return Promise.resolve()
  reset(node)
  return node.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateY(${y}px)` }],
    { duration, easing: EASE, fill: 'forwards' }).finished.catch(() => {})
}

// Opens a list from zero height. Call it right after the list has been shown.
export async function reveal(list) {
  if (!canAnimate() || !list) return
  const height = list.getBoundingClientRect().height
  list.style.overflow = 'hidden'
  await play(list, [{ height: '0px', opacity: 0 }, { height: `${height}px`, opacity: 1 }])
  list.style.overflow = ''
}

// Closes a list to zero height. The caller removes the rows afterwards.
export async function collapse(list) {
  if (!canAnimate() || !list) return
  const height = list.getBoundingClientRect().height
  list.style.overflow = 'hidden'
  await list.animate([{ height: `${height}px`, opacity: 1 }, { height: '0px', opacity: 0 }],
    { duration: FAST, easing: EASE, fill: 'forwards' }).finished.catch(() => {})
}

// FLIP: remember where keyed items are, redraw, then slide each item from its old place.
export function measure(container) {
  const rects = new Map()
  for (const node of container.querySelectorAll('[data-flip]')) {
    const { top, bottom } = node.getBoundingClientRect()
    rects.set(node.dataset.flip, { top, bottom })
  }
  return rects
}

export function flip(container, before) {
  if (!canAnimate() || !before.size) return
  const margin = 120
  const visible = (top, bottom) => bottom > -margin && top < innerHeight + margin
  const nodes = [...container.querySelectorAll('[data-flip]')]
  const now = new Map(nodes.map(node => {
    const { top, bottom } = node.getBoundingClientRect()
    return [node, { top, bottom }]
  }))
  // How far each section moves, so its rows are only offset by what the section does not cover.
  const sectionShift = new Map()
  const newSections = new Set()
  for (const node of nodes) {
    if (!node.dataset.flip.startsWith('g:')) continue
    const old = before.get(node.dataset.flip)
    sectionShift.set(node, old ? old.top - now.get(node).top : 0)
    if (!old) newSections.add(node)
  }
  for (const node of nodes) {
    const { top, bottom } = now.get(node)
    const old = before.get(node.dataset.flip)
    const parentShift = sectionShift.get(node.closest('[data-flip^="g:"]')) ?? 0
    const isSection = sectionShift.has(node)
    if (!old) {
      const inNewSection = newSections.has(node.closest('[data-flip^="g:"]')) && !isSection
      if (!inNewSection && visible(top, bottom)) enter(node, 6)
      continue
    }
    const shift = isSection ? old.top - top : old.top - top - parentShift
    if (Math.abs(shift) < 2 || !(visible(top, bottom) || visible(old.top, old.bottom))) continue
    node.animate([{ transform: `translateY(${shift}px)` }, { transform: 'none' }],
      { duration: 200, easing: EASE })
  }
}
