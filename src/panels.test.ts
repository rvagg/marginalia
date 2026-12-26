import assert from 'node:assert/strict'
import { test } from 'node:test'
import { layOutPanels } from '../ui/panels.js'

const comments = (room: number, wanted?: Parameters<typeof layOutPanels>[1]) => {
  const { width, over } = layOutPanels(room, wanted).comments
  return over ? `${width} over` : `${width} beside`
}

test('the comments sit beside the diff while it keeps its room', () => {
  assert.equal(comments(1920), '480 beside')
  assert.equal(comments(1288), '480 beside')
  assert.equal(comments(1287), '480 over')
  assert.equal(comments(992, { tree: null }), '480 beside')
  assert.equal(comments(991, { tree: null }), '480 over')
  assert.equal(comments(1200, { tree: 200 }), '480 beside')
  assert.equal(comments(1200, { comments: 380 }), '380 beside')
})

test('widened comments shrink to fit before they slide over the diff', () => {
  assert.equal(comments(1920, { comments: 900 }), '900 beside')
  assert.equal(comments(1400, { comments: 900 }), '592 beside')
  assert.equal(comments(1200, { comments: 900 }), '900 over')
  assert.equal(comments(1400, { tree: 700, comments: 900 }), '900 over')
})

test('dragging a panel to its limit leaves the diff its room, or covers it', () => {
  assert.equal(layOutPanels(1920).tree.max, 1920 - 512)
  assert.equal(layOutPanels(1920).comments.max, 1920 - 512 - 296)
  assert.equal(layOutPanels(1200).comments.max, 1200)
  assert.equal(layOutPanels(1000).tree.max, 1000)
})

test('the tree slides over the diff below its breakpoint, taking no room from the comments', () => {
  assert.equal(layOutPanels(1012).tree.over, false)
  assert.equal(layOutPanels(1011).tree.over, true)
  assert.equal(comments(1011), '480 beside')
})

test('a chosen width stays within the panel\'s limits and the window', () => {
  assert.equal(layOutPanels(1920, { tree: 20 }).tree.width, 160)
  assert.equal(layOutPanels(1200, { tree: 1000 }).tree.width, 688)
  assert.equal(comments(1920, { comments: 20 }), '320 beside')
  assert.equal(comments(390), '390 over')
  assert.equal(layOutPanels(390, { tree: 600 }).tree.width, 390)
})
