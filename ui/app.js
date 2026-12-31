import { createAnchor, locateAnchor } from './anchor.js'
import { createBasePicker } from './base-picker.js'
import { createDrawings, keptTime } from './drawings.js'
import { commentRanges, cutDiff, expandDiff, fileLines, fileRows, findRows, fitsDiff, hiddenGaps, moveRanges, newBlobId, stepRange, textOf, wholeFileRanges } from './expand.js'
import { sortFileDiffs } from './file-order.js'
import { filePaths } from './file-paths.js'
import { buildTree, treeKey } from './file-tree.js'
import { createPanels, createTabPanel, TREE_BESIDE } from './panels.js'
import { markCommenting, pickLines, rowsBetween } from './pick-lines.js'

(function () {
  'use strict'

  // --- Icons ---
  const ICON_COMMENT = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M1 2.75C1 1.784 1.784 1 2.75 1h10.5c.966 0 1.75.784 1.75 1.75v7.5A1.75 1.75 0 0 1 13.25 12H9.06l-2.573 2.573A1.458 1.458 0 0 1 4 13.543V12H2.75A1.75 1.75 0 0 1 1 10.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h4.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"></path></svg>'
  const ICON_CHEVRON = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M12.78 5.22a.749.749 0 0 1 0 1.06l-4.25 4.25a.749.749 0 0 1-1.06 0L3.22 6.28a.749.749 0 1 1 1.06-1.06L8 8.939l3.72-3.719a.749.749 0 0 1 1.06 0Z"/></svg>'
  const ICON_SQUARE = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M2.5 2.75C2.5 2.61193 2.61193 2.5 2.75 2.5H13.25C13.3881 2.5 13.5 2.61193 13.5 2.75V13.25C13.5 13.3881 13.3881 13.5 13.25 13.5H2.75C2.61193 13.5 2.5 13.3881 2.5 13.25V2.75ZM2.75 1C1.7835 1 1 1.7835 1 2.75V13.25C1 14.2165 1.7835 15 2.75 15H13.25C14.2165 15 15 14.2165 15 13.25V2.75C15 1.7835 14.2165 1 13.25 1H2.75Z"/></svg>'
  const ICON_CHECKBOX = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M2.75 1h10.5c.967 0 1.75.783 1.75 1.75v10.5A1.75 1.75 0 0 1 13.25 15H2.75A1.75 1.75 0 0 1 1 13.25V2.75C1 1.783 1.783 1 2.75 1Zm9.03 5.28a.749.749 0 1 0-1.06-1.06L6.75 9.189 5.28 7.72a.749.749 0 1 0-1.06 1.06l2 2a.749.749 0 0 0 1.06 0Z"/></svg>'
  const ICON_DISCUSSION = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M1.75 1h8.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 10.25 10H7.061l-2.574 2.573A1.458 1.458 0 0 1 2 11.543V10h-.25A1.75 1.75 0 0 1 0 8.25v-5.5C0 1.784.784 1 1.75 1ZM1.5 2.75v5.5c0 .138.112.25.25.25h1a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h3.5a.25.25 0 0 0 .25-.25v-5.5a.25.25 0 0 0-.25-.25h-8.5a.25.25 0 0 0-.25.25Zm13 2a.25.25 0 0 0-.25-.25h-.5a.75.75 0 0 1 0-1.5h.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 14.25 12H14v1.543a1.458 1.458 0 0 1-2.487 1.03L9.22 12.28a.749.749 0 0 1 .326-1.275.749.749 0 0 1 .734.215l2.22 2.22v-2.19a.75.75 0 0 1 .75-.75h1a.25.25 0 0 0 .25-.25Z"/></svg>'
  const ICON_FOLD = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M10.896 2H8.75V.75a.75.75 0 0 0-1.5 0V2H5.104a.25.25 0 0 0-.177.427l2.896 2.896a.25.25 0 0 0 .354 0l2.896-2.896A.25.25 0 0 0 10.896 2ZM8.75 15.25a.75.75 0 0 1-1.5 0V14H5.104a.25.25 0 0 1-.177-.427l2.896-2.896a.25.25 0 0 1 .354 0l2.896 2.896a.25.25 0 0 1-.177.427H8.75v1.25Zm-6.5-6.5a.75.75 0 0 0 0-1.5h-.5a.75.75 0 0 0 0 1.5h.5ZM6 8a.75.75 0 0 1-.75.75h-.5a.75.75 0 0 1 0-1.5h.5A.75.75 0 0 1 6 8Zm2.25.75a.75.75 0 0 0 0-1.5h-.5a.75.75 0 0 0 0 1.5h.5ZM12 8a.75.75 0 0 1-.75.75h-.5a.75.75 0 0 1 0-1.5h.5A.75.75 0 0 1 12 8Zm2.25.75a.75.75 0 0 0 0-1.5h-.5a.75.75 0 0 0 0 1.5h.5Z"/></svg>'
  const ICON_X = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M3.72 3.72a.75.75 0 0 1 1.06 0L8 6.94l3.22-3.22a.749.749 0 0 1 1.275.326.749.749 0 0 1-.215.734L9.06 8l3.22 3.22a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215L8 9.06l-3.22 3.22a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z"/></svg>'
  const ICON_DIR = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M1.75 1A1.75 1.75 0 0 0 0 2.75v10.5C0 14.216.784 15 1.75 15h12.5A1.75 1.75 0 0 0 16 13.25v-8.5A1.75 1.75 0 0 0 14.25 3H7.5a.25.25 0 0 1-.2-.1l-.9-1.2C6.07 1.26 5.55 1 5 1H1.75Z"/></svg>'
  const ICON_DIR_OPEN = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M.513 1.513A1.75 1.75 0 0 1 1.75 1h3.5c.55 0 1.07.26 1.4.7l.9 1.2a.25.25 0 0 0 .2.1H13a1 1 0 0 1 1 1v.5H2.75a.75.75 0 0 0 0 1.5h11.978a1 1 0 0 1 .994 1.117L15 13.25A1.75 1.75 0 0 1 13.25 15H1.75A1.75 1.75 0 0 1 0 13.25V2.75c0-.464.184-.91.513-1.237Z"/></svg>'
  const ICON_CLOCK = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm7-3.25v2.992l2.028.812a.75.75 0 0 1-.557 1.392l-2.5-1A.751.751 0 0 1 7 8.25v-3.5a.75.75 0 0 1 1.5 0Z"></path></svg>'
  const ICON_FILE = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M2 1.75C2 .784 2.784 0 3.75 0h6.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v9.586A1.75 1.75 0 0 1 13.25 16h-9.5A1.75 1.75 0 0 1 2 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h9.5a.25.25 0 0 0 .25-.25V6h-2.75A1.75 1.75 0 0 1 9 4.25V1.5Zm6.75.062V4.25c0 .138.112.25.25.25h2.688l-.011-.013-2.914-2.914-.013-.011Z"/></svg>'
  const ICON_SIDEBAR = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="m4.177 7.823 2.396-2.396A.25.25 0 0 1 7 5.604v4.792a.25.25 0 0 1-.427.177L4.177 8.177a.25.25 0 0 1 0-.354Z"/><path d="M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v12.5A1.75 1.75 0 0 1 14.25 16H1.75A1.75 1.75 0 0 1 0 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25H9.5v-13Zm12.5 13a.25.25 0 0 0 .25-.25V1.75a.25.25 0 0 0-.25-.25H11v13Z"/></svg>'
  const ICON_SIDEBAR_CLOSE = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M6.823 7.823a.25.25 0 0 1 0 .354l-2.396 2.396A.25.25 0 0 1 4 10.396V5.604a.25.25 0 0 1 .427-.177Z"/><path d="M1.75 0h12.5C15.216 0 16 .784 16 1.75v12.5A1.75 1.75 0 0 1 14.25 16H1.75A1.75 1.75 0 0 1 0 14.25V1.75C0 .784.784 0 1.75 0ZM1.5 1.75v12.5c0 .138.112.25.25.25H9.5v-13H1.75a.25.25 0 0 0-.25.25ZM11 14.5h3.25a.25.25 0 0 0 .25-.25V1.75a.25.25 0 0 0-.25-.25H11Z"/></svg>'
  const ICON_ADDED = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M2.75 1h10.5c.966 0 1.75.784 1.75 1.75v10.5A1.75 1.75 0 0 1 13.25 15H2.75A1.75 1.75 0 0 1 1 13.25V2.75C1 1.784 1.784 1 2.75 1Zm10.5 1.5H2.75a.25.25 0 0 0-.25.25v10.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25V2.75a.25.25 0 0 0-.25-.25ZM8 4a.75.75 0 0 1 .75.75v2.5h2.5a.75.75 0 0 1 0 1.5h-2.5v2.5a.75.75 0 0 1-1.5 0v-2.5h-2.5a.75.75 0 0 1 0-1.5h2.5v-2.5A.75.75 0 0 1 8 4Z"/></svg>'
  const ICON_MODIFIED = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M13.25 1c.966 0 1.75.784 1.75 1.75v10.5A1.75 1.75 0 0 1 13.25 15H2.75A1.75 1.75 0 0 1 1 13.25V2.75C1 1.784 1.784 1 2.75 1ZM2.75 2.5a.25.25 0 0 0-.25.25v10.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25V2.75a.25.25 0 0 0-.25-.25ZM8 10a2 2 0 1 1-.001-3.999A2 2 0 0 1 8 10Z"/></svg>'
  const ICON_REMOVED = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M13.25 1c.966 0 1.75.784 1.75 1.75v10.5A1.75 1.75 0 0 1 13.25 15H2.75A1.75 1.75 0 0 1 1 13.25V2.75C1 1.784 1.784 1 2.75 1ZM2.75 2.5a.25.25 0 0 0-.25.25v10.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25V2.75a.25.25 0 0 0-.25-.25Zm8.5 6.25h-6.5a.75.75 0 0 1 0-1.5h6.5a.75.75 0 0 1 0 1.5Z"/></svg>'
  const ICON_RENAMED = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M13.25 1c.966 0 1.75.784 1.75 1.75v10.5A1.75 1.75 0 0 1 13.25 15H2.75A1.75 1.75 0 0 1 1 13.25V2.75C1 1.784 1.784 1 2.75 1ZM2.75 2.5a.25.25 0 0 0-.25.25v10.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25V2.75a.25.25 0 0 0-.25-.25Zm9.03 6.03-3.25 3.25a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734l1.97-1.97H4.75a.75.75 0 0 1 0-1.5h4.69L7.47 5.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018l3.25 3.25a.75.75 0 0 1 0 1.06Z"/></svg>'
  const ICON_SEARCH = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M10.68 11.74a6 6 0 0 1-7.922-8.982 6 6 0 0 1 8.982 7.922l3.04 3.04a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215ZM11.5 7a4.499 4.499 0 1 0-8.997 0A4.499 4.499 0 0 0 11.5 7Z"/></svg>'
  const ICON_UNFOLD = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="m8.177.677 2.896 2.896a.25.25 0 0 1-.177.427H8.75v1.25a.75.75 0 0 1-1.5 0V4H5.104a.25.25 0 0 1-.177-.427L7.823.677a.25.25 0 0 1 .354 0ZM7.25 10.75a.75.75 0 0 1 1.5 0V12h2.146a.25.25 0 0 1 .177.427l-2.896 2.896a.25.25 0 0 1-.354 0l-2.896-2.896A.25.25 0 0 1 5.104 12H7.25v-1.25Zm-5-2a.75.75 0 0 0 0-1.5h-.5a.75.75 0 0 0 0 1.5h.5ZM6 8a.75.75 0 0 1-.75.75h-.5a.75.75 0 0 1 0-1.5h.5A.75.75 0 0 1 6 8Zm2.25.75a.75.75 0 0 0 0-1.5h-.5a.75.75 0 0 0 0 1.5h.5ZM12 8a.75.75 0 0 1-.75.75h-.5a.75.75 0 0 1 0-1.5h.5A.75.75 0 0 1 12 8Zm2.25.75a.75.75 0 0 0 0-1.5h-.5a.75.75 0 0 0 0 1.5h.5Z"></path></svg>'
  const ICON_FOLD_UP = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M7.823 1.677 4.927 4.573A.25.25 0 0 0 5.104 5H7.25v3.236a.75.75 0 1 0 1.5 0V5h2.146a.25.25 0 0 0 .177-.427L8.177 1.677a.25.25 0 0 0-.354 0ZM13.75 11a.75.75 0 0 0 0 1.5h.5a.75.75 0 0 0 0-1.5h-.5Zm-3.75.75a.75.75 0 0 1 .75-.75h.5a.75.75 0 0 1 0 1.5h-.5a.75.75 0 0 1-.75-.75ZM7.75 11a.75.75 0 0 0 0 1.5h.5a.75.75 0 0 0 0-1.5h-.5ZM4 11.75a.75.75 0 0 1 .75-.75h.5a.75.75 0 0 1 0 1.5h-.5a.75.75 0 0 1-.75-.75ZM1.75 11a.75.75 0 0 0 0 1.5h.5a.75.75 0 0 0 0-1.5h-.5Z"></path></svg>'
  const ICON_FOLD_DOWN = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="m8.177 14.323 2.896-2.896a.25.25 0 0 0-.177-.427H8.75V7.764a.75.75 0 1 0-1.5 0V11H5.104a.25.25 0 0 0-.177.427l2.896 2.896a.25.25 0 0 0 .354 0ZM2.25 5a.75.75 0 0 0 0-1.5h-.5a.75.75 0 0 0 0 1.5h.5ZM6 4.25a.75.75 0 0 1-.75.75h-.5a.75.75 0 0 1 0-1.5h.5a.75.75 0 0 1 .75.75ZM8.25 5a.75.75 0 0 0 0-1.5h-.5a.75.75 0 0 0 0 1.5h.5ZM12 4.25a.75.75 0 0 1-.75.75h-.5a.75.75 0 0 1 0-1.5h.5a.75.75 0 0 1 .75.75Zm2.25.75a.75.75 0 0 0 0-1.5h-.5a.75.75 0 0 0 0 1.5h.5Z"></path></svg>'
  const ICON_FILE_DIFF = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M1 1.75C1 .784 1.784 0 2.75 0h7.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v9.586A1.75 1.75 0 0 1 13.25 16H2.75A1.75 1.75 0 0 1 1 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25V4.664a.25.25 0 0 0-.073-.177l-2.914-2.914a.25.25 0 0 0-.177-.073ZM8 3.25a.75.75 0 0 1 .75.75v1.5h1.5a.75.75 0 0 1 0 1.5h-1.5v1.5a.75.75 0 0 1-1.5 0V7h-1.5a.75.75 0 0 1 0-1.5h1.5V4A.75.75 0 0 1 8 3.25Zm-3 8a.75.75 0 0 1 .75-.75h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1-.75-.75Z"/></svg>'
  const ICON_DRAWING = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M1.75 2h4.5C7.216 2 8 2.784 8 3.75V5h2.25C11.216 5 12 5.784 12 6.75V9h2.25c.966 0 1.75.784 1.75 1.75v1.5A1.75 1.75 0 0 1 14.25 14h-4.5A1.75 1.75 0 0 1 8 12.25v-1.5C8 9.784 8.784 9 9.75 9h.75V6.75a.25.25 0 0 0-.25-.25H8v.25A1.75 1.75 0 0 1 6.25 8.5h-4.5A1.75 1.75 0 0 1 0 6.75v-3C0 2.784.784 2 1.75 2Zm0 1.5a.25.25 0 0 0-.25.25v3c0 .138.112.25.25.25h4.5a.25.25 0 0 0 .25-.25v-3a.25.25 0 0 0-.25-.25Zm8 7a.25.25 0 0 0-.25.25v1.5c0 .138.112.25.25.25h4.5a.25.25 0 0 0 .25-.25v-1.5a.25.25 0 0 0-.25-.25Z"/></svg>'
  const ICON_COPY = '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 0 1 0 1.5h-1.5a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-1.5a.75.75 0 0 1 1.5 0v1.5A1.75 1.75 0 0 1 9.25 16h-7.5A1.75 1.75 0 0 1 0 14.25Z"></path><path d="M5 1.75C5 .784 5.784 0 6.75 0h7.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0 1 14.25 11h-7.5A1.75 1.75 0 0 1 5 9.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"></path></svg>'

  // --- Theme ---

  const themeToggle = document.getElementById('theme-toggle')
  const hljsLight = document.getElementById('hljs-light')
  const hljsDark = document.getElementById('hljs-dark')

  function applyTheme(dark) {
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light')
    themeToggle.textContent = dark ? '\u2600' : '\u263E'
    themeToggle.title = dark ? 'Switch to light mode' : 'Switch to dark mode'
    hljsLight.disabled = dark
    hljsDark.disabled = !dark
  }

  const savedTheme = localStorage.getItem('marginalia-theme')
  const prefersDark = savedTheme === 'dark' || (!savedTheme && window.matchMedia('(prefers-color-scheme: dark)').matches)
  applyTheme(prefersDark)

  themeToggle.addEventListener('click', () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark'
    applyTheme(!isDark)
    localStorage.setItem('marginalia-theme', !isDark ? 'dark' : 'light')
  })

  // --- State ---
  // thread_id -> { file, target, messages, el, outdated, resolved, collapsed, reply }
  const threads = {}
  const viewedFiles = {} // filename -> diff hash (to detect changes)
  const collapsedFiles = {}
  let pendingPermission = null
  let agentName = 'agent'
  let reviewerName = 'you'
  // Threads with a comment the agent has had a while and shows no sign of having.
  let unseen = new Set()

  // --- Elements ---
  const fileTree = document.getElementById('file-tree')
  const treeList = document.getElementById('tree-list')
  const treeToggle = document.getElementById('tree-toggle')
  const treeFilter = document.getElementById('tree-filter')
  const diffContainer = document.getElementById('diff-container')
  const loadingState = document.getElementById('loading-state')
  const emptyState = document.getElementById('empty-state')
  const projectDirEl = document.getElementById('project-dir')
  const sessionTitleEl = document.getElementById('session-title')
  const sessionIdEl = document.getElementById('session-id')
  const sessionSepEl = document.getElementById('session-sep')
  const statusEl = document.getElementById('status')
  const askNotice = document.getElementById('ask-notice')
  const permissionBar = document.getElementById('permission-bar')
  const permissionText = document.getElementById('permission-text')
  const permissionApprove = document.getElementById('permission-approve')
  const permissionDeny = document.getElementById('permission-deny')
  const commentsPanel = document.getElementById('comments-panel')
  const commentsList = document.getElementById('comments-list')
  const earlierFold = document.getElementById('earlier')
  const earlierCommits = document.getElementById('earlier-commits')
  const commentsToggle = document.getElementById('comments-toggle')
  const commentsCount = document.getElementById('comments-count')
  const minimizeToggle = document.getElementById('minimize-toggle')
  const generalInput = document.getElementById('general-input')
  const generalSend = document.getElementById('general-send')
  const unsentBtn = document.getElementById('unsent')
  const chatToggle = document.getElementById('chat-toggle')
  const baseBtn = document.getElementById('base')

  const layOutPanels = createPanels({ tree: fileTree, comments: commentsPanel, onDrag: skipHiddenFiles })

  // --- Drawings ---

  const tabCommentBtn = document.getElementById('tab-comment')
  const tabComments = document.getElementById('tab-comments')
  tabCommentBtn.insertAdjacentHTML('afterbegin', ICON_COMMENT)
  tabCommentBtn.addEventListener('click', commentOnTab)
  createTabPanel(tabComments)

  const drawings = createDrawings({
    tabs: document.getElementById('view-tabs'),
    diff: diffContainer,
    frames: document.getElementById('drawings'),
    closedButton: document.getElementById('closed-drawings'),
    closedList: document.getElementById('closed-list'),
    icons: { diff: ICON_FILE_DIFF, drawing: ICON_DRAWING, close: ICON_X },
    send,
    openFile: (file, line) => { void showLine(file, line) },
    changesIn,
    drawCode,
    comment: commentOnCode,
    commentsOn,
    toggleThread: (id) => { if (threads[id]) toggleThread(threads[id]) },
    isWriting: () => document.activeElement.matches('#stage textarea') || drawings.isWriting(),
    onShow: (id) => {
      tabCommentBtn.classList.toggle('hidden', !id)
      for (const notes of tabComments.children) notes.classList.toggle('hidden', notes.dataset.drawing !== id)
      // A reply can be written in the diff and carried on in a tab.
      for (const thread of Object.values(threads)) if (thread.reply) renderThread(thread)
    }
  })

  // The conversations about a drawing. Under it, they leave it in place.
  function tabNotes(id) {
    const found = [...tabComments.children].find((notes) => notes.dataset.drawing === id)
    if (found) return found
    const notes = document.createElement('div')
    notes.className = 'mg-tab-notes'
    notes.dataset.drawing = id
    notes.classList.toggle('hidden', drawings.shown()?.id !== id)
    tabComments.append(notes)
    return notes
  }

  function commentOnTab() {
    const drawing = drawings.shown()
    const notes = tabNotes(drawing.id)
    const open = notes.querySelector('.comment-input-row:not([data-draft]) textarea')
    if (open) return open.focus()
    const el = document.createElement('div')
    el.className = 'comment-input-row'
    notes.append(el)
    const input = createCommentInput(null, null, { tr: el, cell: el }, drawing)
    el.scrollIntoView({ block: 'end' })
    input.focus()
  }

  // With their drawings gone, boxes left open wait in the Comments panel: one
  // about a tab as a general comment, and one on code naming its line.
  function releaseTabDrafts() {
    const boxes = [...tabComments.querySelectorAll('.comment-input-row'), ...tabCards.querySelectorAll('.comment-input-row')]
    for (const box of boxes) {
      const input = commentInputs.get(box)
      input.drawing = null
      if (input.target) input.setAway(true)
      else box.querySelector('.mg-thread-title').textContent = 'General comment'
      commentsList.append(box)
    }
    tabComments.replaceChildren()
    if (boxes.length) openPanel()
  }

  // Takes the diff to a file, and to a line of its new version if one is given.
  async function showLine(file, line) {
    const path = shownPath(file)
    if (!diffIndex.has(path)) return
    goToFile(path)
    if (!line) return
    const { chunk, setCollapsed } = diffIndex.get(path)
    setCollapsed?.(false)
    const findRow = () => diffIndex.get(path)?.right.rows.get(line)
    if (!findRow()) {
      await expandFile(chunk, path, ({ lines, ranges }) => {
        if (line <= lines.length) ranges.push([Math.max(1, line - 3), Math.min(lines.length, line + 3)])
      })
    }
    const row = findRow()
    if (!row) return
    row.scrollIntoView({ block: 'center', behavior: 'instant' })
    row.classList.add('mg-landed')
    row.addEventListener('animationend', () => row.classList.remove('mg-landed'), { once: true })
  }

  // The lines a drawing asks for, as rows that look as they do in the diff.
  function drawCode({ file, text }, range, changes) {
    const holder = document.createElement('div')
    drawDiff(holder, cutDiff(changes, file, fileLines(text), range))
    const table = holder.querySelector('.d2h-diff-table')
    table.querySelector('tr:has(.d2h-info)').remove()
    return table.outerHTML
  }

  // --- Comments on a tab's code ---

  // The threads and boxes under a tab's lines live here, out of sight. The
  // tab's frame shows copies of them, so they are drawn and sent like any other.
  const tabCards = document.getElementById('tab-cards')
  new MutationObserver(() => drawings.tellComments()).observe(tabCards, { subtree: true, childList: true, characterData: true, attributes: true })
  let drafts = 0

  // The rows of a version of a file that a tab shows, deleted lines included.
  // Kept with the changes they were read from, until those or the file differ.
  const sourceRows = new WeakMap()
  function rowsOf(source) {
    const changes = changesIn(source)
    if (sourceRows.get(source)?.changes !== changes) sourceRows.set(source, { changes, file: fileRows(changes, fileLines(source.text)) })
    return sourceRows.get(source).file
  }

  // A file's part of the diff, for a kept copy as it was then.
  function changesIn({ file, live, changes = null }) {
    return live ? diffIndex.get(file)?.chunk ?? null : changes
  }

  // The path a comment on a kept copy carries: for a deleted line, the one it was deleted from.
  function pathIn({ file, changes }, { side }) {
    return side === 'left' && changes ? filePaths(changes).from : file
  }

  // A target as lineTarget makes for the diff, from the names of the first and last rows.
  function codeTarget(source, [first, last]) {
    const { live, commit, keptAt, from } = source
    const file = rowsOf(source)
    const [start, end] = [first, last].map((name) => file.rows.findIndex((row) => row.name === name))
    const rows = start === -1 ? [] : file.rows.slice(start, end + 1)
    if (!rows.length) return null
    const point = (row) => {
      // The agent reads a commit's version of a file as it does the diff's old side.
      const side = commit || row.right === null ? 'left' : 'right'
      return { side, anchor: createAnchor(file[side], row[side]) }
    }
    return {
      ...point(rows.at(-1)), commit, keptAt, kept: !live && !commit,
      // The commit that has a copy's deleted lines. The diff may have moved on from it.
      ...(from && rows.some(({ right }) => right === null) && { base: from }),
      ...(rows.length > 1 && { start: point(rows[0]), code: textOf(rows) })
    }
  }

  // A target with its lines numbered as in the file now, or null if they changed.
  function movedTarget(target, file) {
    const rows = findRows(target, file)
    if (!rows) return null
    const move = ({ side }, row) => ({ side, anchor: createAnchor(file[side], row[side]) })
    return { ...move(target, rows.at(-1)), ...(target.start && { start: move(target.start, rows[0]) }) }
  }

  function commentOnCode(drawing, source, lines, block) {
    const target = codeTarget(source, lines)
    if (!target) return null
    const file = pathIn(source, target)
    const isOn = (other) => ['side', 'commit', 'keptAt', 'kept'].every((key) => other[key] === target[key]) && other.anchor.line === target.anchor.line
    const open = codeDrafts().find((draft) => draft.drawing === drawing && draft.file === file && isOn(draft.target))
    if (open) return open.el.dataset.draft
    const el = document.createElement('div')
    el.className = 'comment-input-row'
    el.dataset.draft = `d_${++drafts}`
    createCommentInput(file, target, { tr: el, cell: el }, drawing)
    commentInputs.get(el).block = block
    tabCards.append(el)
    placeCodeDrafts()
    return el.dataset.draft
  }

  // The boxes open on code in a tab, under its line or, if that has gone, under the drawing.
  function codeDrafts() {
    return [...tabCards.children, ...tabComments.querySelectorAll('[data-draft]')].filter((el) => commentInputs.has(el))
      .map((el) => ({ el, ...commentInputs.get(el) }))
  }

  // Keeps each open box by its line as the code in its tab changes.
  function placeCodeDrafts() {
    for (const { el, file, target, drawing, follow, setAway } of codeDrafts()) {
      const versions = Object.values(drawing.code.sources).filter((source) => isAbout({ file, target }, source))
      if (versions.length && !isFixed(target) && !target.kept) {
        const live = versions.find(({ live }) => live)
        follow(live ? movedTarget(target, rowsOf(live)) : null)
      }
      const away = commentInputs.get(el).changed ? !versions.length : !drawings.hasRow(drawing.id, rowFinder({ file, target }))
      const host = away ? tabNotes(drawing.id) : tabCards
      if (el.parentElement !== host) host.append(el)
      setAway(away)
    }
  }

  // Whether a comment is on a commit's code or a kept copy, which edits don't change.
  function isFixed(target) {
    return Boolean(target?.commit || target?.keptAt)
  }

  // Whether a comment is on a line of this version of a file.
  function isAbout({ file, target }, version) {
    return Boolean(target) && target.commit === version.commit && target.keptAt === version.keptAt &&
      (isFixed(target) ? file === pathIn(version, target) : shownPath(file) === version.file)
  }

  // Finds the row a comment goes under in a version of a file, if it's on that version.
  function rowFinder({ file, target }) {
    return (source) => isAbout({ file, target }, source) ? findRows(target, rowsOf(source))?.at(-1) ?? null : null
  }

  // The threads and open boxes on a version of a file, for a drawing that shows it.
  function commentsOn(drawing, source) {
    const about = (comment) => isAbout(comment, source)
    const open = Object.values(threads).filter(about)
    const boxes = [...tabCards.children].map((el) => ({ el, ...commentInputs.get(el) })).filter((box) => box.drawing?.id === drawing.id && about(box))
    if (!open.length && !boxes.length) return []
    const linesOf = (target) => {
      const rows = findRows(target, rowsOf(source))
      return rows && [rows[0].name, rows.at(-1).name]
    }
    return [
      ...open.map((thread) => ({
        id: thread.id, lines: linesOf(thread.target),
        card: minimized && !thread.shown ? null : tabCard(thread),
        ...(minimized && { bubble: bubble(thread).outerHTML })
      })).filter(({ lines }) => lines),
      ...boxes.map(({ el, target, changed, block }) => ({ id: el.dataset.draft, lines: changed ? null : linesOf(target), card: el, block }))
    ]
  }

  function tabCard(thread) {
    if (!thread.tabEl) {
      thread.tabEl = document.createElement('div')
      tabCards.append(thread.tabEl)
      mountCard(thread, 'inline', thread.tabEl)
    }
    return thread.tabEl
  }

  document.addEventListener('click', (e) => {
    const link = e.target.closest('[data-drawing]')
    if (!link) return
    drawings.open(link.dataset.drawing)
    uncoverStage()
  })

  // --- File tree ---

  const STATUS_ICONS = {
    added: [ICON_ADDED, 'Added'],
    deleted: [ICON_REMOVED, 'Deleted'],
    moved: [ICON_RENAMED, 'Renamed'],
    changed: [ICON_MODIFIED, 'Modified']
  }
  const collapsedDirs = new Set()
  let activeFile = null
  const wideLayout = window.matchMedia(`(min-width: ${TREE_BESIDE}px)`)

  fileTree.querySelector('.mg-filter-icon').innerHTML = ICON_SEARCH

  function renderTree() {
    const files = [...diffIndex.keys()]
    document.getElementById('tree-count').textContent = files.length
    const query = treeFilter.value.trim().toLowerCase()
    const shown = query ? files.filter(f => f.toLowerCase().includes(query)) : files
    const comments = new Map()
    for (const t of Object.values(threads)) {
      if (!t.file || t.resolved) continue
      const path = shownPath(t.file)
      comments.set(path, (comments.get(path) ?? 0) + 1)
    }

    const rows = []
    const walk = (nodes, depth) => {
      for (const node of nodes) {
        const li = document.createElement('li')
        li.setAttribute('role', 'treeitem')
        li.setAttribute('aria-level', depth + 1)
        li.tabIndex = -1
        li.style.setProperty('--depth', depth)
        if (node.type === 'dir') {
          // A filter shows every match, whatever was collapsed.
          const open = Boolean(query) || !collapsedDirs.has(node.path)
          li.className = 'mg-tree-row mg-tree-dir'
          li.setAttribute('aria-expanded', String(open))
          li.title = node.path
          // A deleted file can share its path with a new directory.
          li.dataset.path = node.path + '/'
          li.innerHTML = `<span class="mg-tree-chevron">${ICON_CHEVRON}</span>` +
            `<span class="mg-tree-icon">${open ? ICON_DIR_OPEN : ICON_DIR}</span><span class="mg-tree-name">${escapeHtml(node.name)}</span>`
          li.addEventListener('click', () => {
            if (query) return
            if (collapsedDirs.has(node.path)) collapsedDirs.delete(node.path)
            else collapsedDirs.add(node.path)
            renderTree()
          })
          rows.push(li)
          if (open) walk(node.children, depth + 1)
          continue
        }
        const entry = diffIndex.get(node.path)
        const status = entry?.wrapper.querySelector('.d2h-tag')?.className.match(/d2h-(added|deleted|moved|changed)/)?.[1] ?? 'changed'
        const [statusIcon, statusLabel] = STATUS_ICONS[status]
        const count = comments.get(node.path)
        li.className = 'mg-tree-row mg-tree-file' + (node.path === activeFile ? ' active' : '')
        li.setAttribute('aria-selected', String(node.path === activeFile))
        li.title = entry && entry.oldPath !== node.path ? `${entry.oldPath} \u2192 ${node.path}` : node.path
        li.dataset.path = node.path
        li.innerHTML = `<span class="mg-tree-icon">${ICON_FILE}</span><span class="mg-tree-name">${escapeHtml(node.name)}</span>` +
          (count ? `<span class="mg-tree-comments" title="${count} unresolved conversation${count === 1 ? '' : 's'}">${ICON_DISCUSSION}${count}</span>` : '') +
          `<span class="mg-tree-status mg-tree-${status}" title="${statusLabel}">${statusIcon}</span>`
        li.addEventListener('click', () => {
          goToFile(node.path)
          if (!wideLayout.matches) setTreeOpen(false)
        })
        rows.push(li)
      }
    }
    if (!diffIndex.has(activeFile)) activeFile = files[0] ?? null
    walk(buildTree(shown), 0)
    if (!rows.length && files.length) {
      const empty = document.createElement('li')
      empty.className = 'mg-tree-empty'
      empty.textContent = 'No files match'
      rows.push(empty)
    }
    // Keyboard focus stays on its row, or its place when the row has gone.
    const focused = document.activeElement
    const place = treeRows().indexOf(focused)
    treeList.replaceChildren(...rows)
    if (place !== -1) {
      const now = treeRows()
      const row = now.find(row => row.dataset.path === focused.dataset.path) ?? now[place] ?? now.at(-1)
      row?.focus({ preventScroll: true })
    }
    setTreeTabStop()
  }

  function treeRows() {
    return [...treeList.querySelectorAll('.mg-tree-row')]
  }

  // Tab stops at one row of the tree: the focused one, else the active file's.
  function setTreeTabStop() {
    const rows = treeRows()
    const stop = rows.find(row => row === document.activeElement) ?? rows.find(row => row.dataset.path === activeFile) ?? rows[0]
    for (const row of rows) row.tabIndex = row === stop ? 0 : -1
  }

  treeList.addEventListener('focusin', setTreeTabStop)
  treeList.addEventListener('focusout', setTreeTabStop)
  treeList.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const row = document.activeElement
    const to = treeKey(treeRows(), row, e.key)
    if (to === undefined) return
    e.preventDefault()
    if (to === 'press') row.click()
    else to?.focus()
  })

  function goToFile(path) {
    drawings.show(null)
    diffIndex.get(path)?.wrapper.scrollIntoView({ block: 'start', behavior: 'instant' })
    jumpTop = diffContainer.scrollTop
    setActiveFile(path)
  }

  function setActiveFile(file) {
    if (file === activeFile) return
    activeFile = file
    for (const row of treeList.querySelectorAll('.mg-tree-file')) {
      const active = row.dataset.path === file
      row.classList.toggle('active', active)
      row.setAttribute('aria-selected', String(active))
      if (active) row.scrollIntoView({ block: 'nearest' })
    }
    setTreeTabStop()
  }

  // The active file is the one whose section holds the top of the view, or
  // the file picked in the tree until the view moves from where that left it:
  // a short file near the end can't reach the top.
  let scrollFrame = 0
  let jumpTop = null
  diffContainer.addEventListener('scroll', () => {
    if (scrollFrame) return
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0
      if (diffContainer.scrollTop === jumpTop) return
      jumpTop = null
      const top = diffContainer.getBoundingClientRect().top + 1
      let current = null
      for (const [file, entry] of diffIndex) {
        if (entry.wrapper.getBoundingClientRect().top > top) break
        current = file
      }
      setActiveFile(current ?? diffIndex.keys().next().value ?? null)
    })
  })

  function setTreeOpen(open, remember = false) {
    if (!open && fileTree.contains(document.activeElement)) treeToggle.focus()
    fileTree.classList.toggle('hidden', !open)
    treeToggle.setAttribute('aria-pressed', String(open))
    treeToggle.innerHTML = open ? ICON_SIDEBAR_CLOSE : ICON_SIDEBAR
    treeToggle.title = open ? 'Hide file tree' : 'Show file tree'
    layOutPanels()
    if (remember && wideLayout.matches) localStorage.setItem('marginalia-tree', open ? '1' : '0')
  }

  treeToggle.addEventListener('click', () => setTreeOpen(fileTree.classList.contains('hidden'), true))
  treeFilter.addEventListener('input', renderTree)
  treeFilter.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { treeFilter.value = ''; renderTree() }
  })
  // Wide, the tree shows unless hidden there before; narrow, it starts closed.
  const treeOnWide = () => wideLayout.matches && localStorage.getItem('marginalia-tree') !== '0'
  wideLayout.addEventListener('change', () => setTreeOpen(treeOnWide()))
  setTreeOpen(treeOnWide())

  // --- Diff base ---

  const basePicker = createBasePicker({
    popover: document.getElementById('base-picker'),
    button: baseBtn,
    search: async (query) => {
      const res = await fetchApi('/api/bases?q=' + encodeURIComponent(query))
      if (!res.ok) throw new Error(res.statusText)
      return res.json()
    },
    choose: (base) => {
      if (ready) send({ type: 'set_base', base })
      else basePicker.fail('Disconnected: choose again once the page has reconnected.')
    }
  })
  document.querySelector('#base-picker .mg-filter-icon').innerHTML = ICON_SEARCH
  document.querySelector('#base-picker .mg-icon-btn').innerHTML = ICON_X

  // `from` is the commit the diff starts at.
  function showBase(base, from) {
    baseBtn.querySelector('.mg-base-name').textContent = base ?? 'HEAD'
    // A base given as a hash already says where the diff starts, if it starts there.
    baseBtn.querySelector('.mg-base-from').textContent = base && !from.startsWith(base) ? from.slice(0, 7) : ''
    baseBtn.title = base ? `The diff starts at ${from}, the merge-base of ${base} and HEAD` : `The diff starts at HEAD, ${from}`
    basePicker.show(base)
  }

  // --- WebSocket ---

  // A token for browsers on other machines arrives once as ?t=. localStorage
  // scopes it to this origin; the address bar drops it.
  const TOKEN_KEY = 'marginalia-token'
  const params = new URLSearchParams(location.search)
  if (params.has('t')) {
    localStorage.setItem(TOKEN_KEY, params.get('t'))
    params.delete('t')
    history.replaceState(null, '', location.pathname + (params.size ? '?' + params : '') + location.hash)
  }

  // A slow repository is polled less often, and a failing diff leaves the view stale: say so.
  function setStatus(text, alert = false) {
    statusEl.textContent = text
    statusEl.title = text
    statusEl.classList.toggle('mg-status-alert', alert)
  }

  function showPoll(poll) {
    if (!poll) return
    if (poll.error) setStatus('diff failed: ' + poll.error, true)
    else setStatus(poll.everyMs >= 1000 ? `watching, every ${Math.round(poll.everyMs / 1000)}s` : 'watching')
  }

  let ws
  // The review this page is showing; another one means its threads are gone.
  let instance = null
  // Set once this socket's init names the review a submission would reach.
  let ready = false
  let disconnectedAt = null
  // When the page last handled a message; a long render mustn't pass for a dead socket.
  let lastHeard = 0
  // A review that stays away this long has most likely stopped for good.
  const GONE_MS = 10000
  // Why the server stopped the review, when it said so before closing.
  let stoppedWhy = null
  const CONNECT_TIMEOUT_MS = 5000

  function connect() {
    const token = localStorage.getItem(TOKEN_KEY)
    ws = new WebSocket('ws://' + location.host + '/', token ? ['marginalia', 'marginalia.' + token] : ['marginalia'])
    // A frozen server accepts the connection and never answers.
    const socket = ws
    setTimeout(() => {
      if (ws === socket && socket.readyState === WebSocket.CONNECTING) dropConnection()
    }, CONNECT_TIMEOUT_MS)
    ws.onopen = () => {
      disconnectedAt = null
      stoppedWhy = null
      document.body.classList.remove('mg-offline')
      drawings.tellComments()
      setStatus('watching')
    }
    ws.onclose = disconnected
    ws.onmessage = (e) => {
      lastHeard = Date.now()
      handleMessage(JSON.parse(e.data))
      lastHeard = Date.now()
    }
  }

  // The agent's title and the client's session ID tell one session's review
  // from another's; the tab falls back to the project's directory name.
  let projectDir = ''
  function showSession(title, session) {
    sessionTitleEl.textContent = title || ''
    sessionTitleEl.title = title || ''
    sessionTitleEl.classList.toggle('hidden', !title)
    if (session !== undefined) {
      sessionIdEl.textContent = session ? session.slice(0, 8) : ''
      sessionIdEl.title = session ? 'Session ' + session : ''
      sessionIdEl.classList.toggle('hidden', !session)
    }
    sessionSepEl.classList.toggle('hidden', sessionTitleEl.classList.contains('hidden') && sessionIdEl.classList.contains('hidden'))
    const name = title || projectDir.split(/[\\/]/).filter(Boolean).pop()
    document.title = name ? name + ' \u00b7 marginalia' : 'marginalia'
  }

  function handleMessage(msg) {
    switch (msg.type) {
      case 'init': {
        const restarted = instance !== null && msg.instance !== instance
        unexpandable.clear()
        instance = msg.instance
        if (restarted) {
          forgetThreads()
          releaseTabDrafts()
          drawings.clear()
        }
        projectDirEl.innerHTML = `<bdi>${escapeHtml(msg.projectDir)}</bdi>`
        projectDir = msg.projectDir
        showSession(msg.title, msg.session)
        showBase(msg.base ?? null, msg.from)
        agentName = typeof msg.agentName === 'string' && msg.agentName ? msg.agentName : 'agent'
        reviewerName = msg.reviewer || 'you'
        showPickup(msg.pickup)
        // First, so that the diff opens the lines they're on.
        loadThreads(msg.threads ?? [], msg.earlier ?? [])
        void showDiff(msg.diff)
        drawings.load(msg.drawings ?? [])
        showPoll(msg.poll)
        ready = true
        resendUnsent(restarted)
        break
      }
      case 'ack': {
        const entry = outbox.get(msg.client_id)
        if (entry) settle(entry, msg.error ? 'failed' : 'sent', msg.error)
        break
      }
      case 'poll':
        showPoll(msg)
        break
      case 'pickup':
        showPickup(msg)
        break
      case 'diff':
        showBase(msg.base ?? null, msg.from)
        drawings.setCode(msg.code ?? {}, msg.diff !== latestDiff)
        if (msg.diff !== latestDiff) {
          void showDiff(msg.diff)
          dismissPermission()
        } else {
          placeCodeDrafts()
        }
        break
      case 'threads': {
        const view = captureView()
        loadThreads(msg.threads, msg.earlier)
        restoreView(view)
        break
      }
      case 'stopped':
        stoppedWhy = typeof msg.why === 'string' ? msg.why : null
        break
      case 'title':
        showSession(msg.title)
        break
      case 'base_error':
        basePicker.fail(msg.error, msg.base)
        break
      case 'permission_dismiss':
        dismissPermission()
        break
      case 'reply':
        showReply(msg.thread_id, msg.text, msg.ephemeral)
        dismissPermission()
        break
      case 'thread':
        applyThread(msg.thread)
        // The agent moving on means its prompt was answered elsewhere; the
        // reviewer's own comments say nothing about it.
        if (msg.thread.messages.at(-1)?.from === 'assistant') dismissPermission()
        break
      case 'status':
        setStatus(msg.text)
        dismissPermission()
        break
      case 'permission':
        showPermission(msg)
        break
      case 'drawing':
        drawings.draw(msg.drawing, msg.open)
        placeCodeDrafts()
        break
      case 'drawing_closed':
        drawings.setClosed(msg.id, msg.closed)
        break
    }
  }
  connect()

  function disconnected() {
    ready = false
    disconnectedAt ??= Date.now()
    document.body.classList.add('mg-offline')
    drawings.tellComments()
    basePicker.fail('Disconnected: choose again once the page has reconnected.')
    for (const entry of outbox.values()) {
      if (entry.state === 'sending') settle(entry, 'unconfirmed')
    }
    const gone = Date.now() - disconnectedAt >= GONE_MS
    setStatus(stoppedWhy ? `stopped ${stoppedWhy}: ask the agent to start it again`
      : gone ? 'disconnected: ask the agent for a new URL' : 'disconnected, retrying', true)
    // A refused handshake looks like any other close; ask the server which it was.
    fetchApi('/api/access').then((res) => {
      if (res.status !== 403) return
      localStorage.removeItem(TOKEN_KEY)
      setStatus('not authorised: open the URL the agent gives you', true)
    }, () => {})
    setTimeout(connect, 2000)
  }

  function fetchApi(path) {
    const token = localStorage.getItem(TOKEN_KEY)
    return fetch(path, token ? { headers: { Authorization: 'Bearer ' + token } } : {})
  }

  // A socket that went quiet, as after the computer sleeps, may never close by itself.
  function dropConnection() {
    ws.onopen = null
    ws.onclose = null
    ws.onmessage = null
    ws.close()
    disconnected()
  }

  // Housekeeping that the reviewer can simply redo; comments go through submit().
  function send(msg) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg))
    }
  }

  // --- Submissions ---

  // A comment, reply or general comment stays in its box until the server
  // acknowledges it. A connection lost meanwhile leaves the outcome unknown:
  // the server may have it. The box then stays locked, and sending again
  // reuses the client_id, which the server handles once. Only a refusal or a
  // restarted review frees the text for editing and a new submission.
  const ACK_TIMEOUT_MS = 5000
  // client_id -> { id, text, compose, label, view, state, error }; state is
  // 'sending', 'unconfirmed', 'failed' or 'sent'.
  const outbox = new Map()

  // compose(text) builds the message; view(entry) shows its progress in its box.
  function submit(text, compose, label, view) {
    const entry = { id: newClientId(), text, compose, label, view, state: 'sending', error: null }
    outbox.set(entry.id, entry)
    // After the caller has kept the id, so its view recognises the entry.
    queueMicrotask(() => transmit(entry))
    return entry.id
  }

  function newClientId() {
    return [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('')
  }

  // The server's cap on a comment's text, checked here so the reviewer hears at once.
  const MAX_COMMENT_BYTES = 64 * 1024

  // Before init, an open socket may belong to a different review.
  function transmit(entry) {
    const msg = { ...entry.compose(entry.text), client_id: entry.id }
    if (new TextEncoder().encode(msg.text).length > MAX_COMMENT_BYTES) {
      return settle(entry, 'failed', `the comment is over ${MAX_COMMENT_BYTES / 1024} KB`)
    }
    if (!ready || ws?.readyState !== WebSocket.OPEN) return settle(entry, 'unconfirmed')
    entry.state = 'sending'
    entry.error = null
    ws.send(JSON.stringify(msg))
    entry.view(entry)
    awaitReply(() => entry.state !== 'sending')
  }

  // Drops the connection when answered() stays false and the socket stays
  // silent for ACK_TIMEOUT_MS. A busy or throttled page runs this late; the
  // reply may be queued behind it, so it waits again rather than drop.
  function awaitReply(answered) {
    const socket = ws
    let due = Date.now() + ACK_TIMEOUT_MS
    const check = () => {
      if (answered() || ws !== socket) return
      const late = Date.now() - due > 1000
      const quiet = Date.now() - lastHeard
      if (late || quiet < ACK_TIMEOUT_MS) {
        due = Date.now() + ACK_TIMEOUT_MS
        setTimeout(check, ACK_TIMEOUT_MS)
      } else {
        dropConnection()
      }
    }
    setTimeout(check, ACK_TIMEOUT_MS)
  }

  // A connection that dies while nothing is being sent shows within a ping.
  const PING_MS = 30000
  setInterval(() => {
    if (!ready || ws.readyState !== WebSocket.OPEN) return
    const sentAt = Date.now()
    ws.send(JSON.stringify({ type: 'ping' }))
    awaitReply(() => lastHeard >= sentAt)
  }, PING_MS)

  function settle(entry, state, error = null) {
    entry.state = state
    entry.error = error
    if (state === 'sent') {
      outbox.delete(entry.id)
      heldDrafts = heldDrafts.filter((draft) => draft.pending !== entry.id)
    }
    entry.view(entry)
    showUnsent()
  }

  function discard(id) {
    if (outbox.delete(id)) showUnsent()
  }

  // Sends a box's text, or its unconfirmed submission again under the same id.
  // Returns the id the box should keep.
  function submitFrom(pending, text, compose, label, view) {
    const entry = outbox.get(pending)
    if (entry?.state === 'unconfirmed') {
      transmit(entry)
      return pending
    }
    if (entry?.state === 'sending') return pending
    discard(pending)
    return submit(text, compose, label, view)
  }

  // An edit after a refusal is what a copy should carry; emptied, it's abandoned.
  function revise(id, text) {
    const entry = outbox.get(id)
    if (entry?.state !== 'failed') return
    if (text) entry.text = text
    else discard(id)
  }

  function resendUnsent(restarted) {
    for (const entry of outbox.values()) {
      if (entry.state !== 'unconfirmed') continue
      if (restarted) settle(entry, 'failed', 'the review restarted')
      else transmit(entry)
    }
  }

  // Shows a submission's progress in its box; returns { locked, busy }: the
  // text can't change while the server may have it, and can't be sent while in flight.
  function showSendState(box, entry) {
    const el = box.querySelector('.mg-send-state')
    const state = entry?.state
    el.textContent = state === 'sending' ? 'Sending...'
      : state === 'unconfirmed' ? 'Not confirmed: disconnected'
        : state === 'failed' ? 'Not sent: ' + entry.error : ''
    el.classList.toggle('mg-send-failed', state === 'unconfirmed' || state === 'failed')
    return { locked: state === 'sending' || state === 'unconfirmed', busy: state === 'sending' }
  }

  function showUnsent() {
    const count = [...outbox.values()].filter((entry) => entry.state !== 'sending').length
    unsentBtn.textContent = `Copy unsent (${count})`
    unsentBtn.classList.toggle('hidden', count === 0)
  }

  unsentBtn.addEventListener('click', () => {
    const text = [...outbox.values()]
      .filter((entry) => entry.state !== 'sending')
      .map((entry) => `${entry.label}:\n\n${entry.text}`)
      .join('\n\n---\n\n')
    copyToClipboard(text).then(() => {
      unsentBtn.textContent = 'Copied'
      setTimeout(showUnsent, 1500)
    }, () => {})
  })

  function dropThread({ id, el, tabEl, bubble }) {
    for (const part of [el, tabEl, bubble]) part?.remove()
    delete threads[id]
  }

  // Thread ids are only unique within a review. An unsent reply draft goes
  // to the outbox, so it can still be copied.
  function forgetThreads() {
    for (const thread of Object.values(threads)) {
      const text = thread.reply?.text.trim()
      if (text && !outbox.has(thread.reply.pending)) {
        const entry = { id: newClientId(), text, compose: null, label: replyLabel(thread), view: () => {}, state: 'failed', error: 'the review restarted' }
        outbox.set(entry.id, entry)
      }
      dropThread(thread)
    }
    showUnsent()
  }

  // --- Diff Rendering ---

  let lastFileDiffs = {}

  function renderDiff(diffText) {
    loadingState.classList.add('hidden')

    if (!diffText || diffText.trim() === '') {
      heldDrafts = saveOpenInputs().map((draft) => ({ ...draft, focused: false }))
      diffContainer.innerHTML = ''
      indexDiff([])
      diffContainer.appendChild(emptyState)
      emptyState.classList.remove('hidden')
      reinjectThreads()
      return
    }

    emptyState.classList.add('hidden')
    diffText = sortFileDiffs(diffText)
    const view = captureView()

    // Split diff into per-file chunks to detect changes
    const currentFileDiffs = {}
    const chunks = splitFiles(diffText)
    for (const chunk of chunks) currentFileDiffs[filePaths(chunk).to] = chunk

    // Unmark viewed files whose diff content changed
    for (const file of Object.keys(viewedFiles)) {
      if (currentFileDiffs[file] && currentFileDiffs[file] !== lastFileDiffs[file]) {
        delete viewedFiles[file]
        delete collapsedFiles[file]
      }
    }
    lastFileDiffs = currentFileDiffs

    const shown = chunks.map(expandChunk)
    // Save open comment inputs before re-render destroys the DOM
    const openInputs = saveOpenInputs()

    drawDiff(diffContainer, shown.join(''))
    indexDiff(chunks, shown)

    buildFileHeaders(chunks.map(modeChange))
    addExpanders(chunks, shown)
    attachGutterHandlers()
    reinjectThreads()
    restoreOpenInputs(openInputs)
    return restoreView(view)
  }

  function drawDiff(container, diffText) {
    // eslint-disable-next-line no-undef
    const diff2htmlUi = new Diff2HtmlUI(container, diffText, {
      outputFormat: 'line-by-line',
      drawFileList: false,
      matching: 'lines',
      renderNothingWhenEmpty: false,
      highlight: true
    })
    diff2htmlUi.draw()
    groupChangeRuns(container)
  }

  function splitFiles(diffText) {
    return diffText.split(/(?=^diff --git )/m).filter(chunk => chunk.startsWith('diff --git '))
  }

  // --- Hidden lines ---

  // The diff the server last sent; a render still waiting on an earlier one gives way.
  let latestDiff = ''
  // A file's `diff --git` line -> { file, id, lines, ranges, all }: its name on
  // the page, the blob ID and lines of its new version, the ranges opened step
  // by step, and whether the whole file was opened. A file has one once it is
  // opened, or searched for a comment's line.
  const expansions = new Map()
  // Blobs that can't be opened: too large, not the text the diff shows, or
  // asked for while disconnected, which a new connection clears.
  const unexpandable = new Set()

  const fileKey = (chunk) => chunk.slice(0, chunk.indexOf('\n'))

  // Opened lines stay open through an edit, so the file's new version comes first.
  async function showDiff(diffText) {
    latestDiff = diffText
    if (expansions.size) {
      const files = new Map(splitFiles(diffText).map((chunk) => [fileKey(chunk), chunk]))
      const edited = []
      for (const [key, expansion] of expansions) {
        const chunk = files.get(key)
        if (!chunk) expansions.delete(key)
        else if (newBlobId(chunk) !== expansion.id) edited.push([expansion, chunk])
      }
      if (edited.length) {
        const versions = await Promise.all(edited.map(([, chunk]) => fetchNewVersion(chunk)))
        if (latestDiff !== diffText) return
        for (const [i, [expansion, chunk]] of edited.entries()) {
          if (versions[i]) storeVersion(chunk, expansion.file, versions[i])
        }
      }
    }
    renderDiff(diffText)
  }

  function storeVersion(chunk, file, lines) {
    const id = newBlobId(chunk)
    const expansion = expansions.get(fileKey(chunk))
    if (!expansion) expansions.set(fileKey(chunk), { file, id, lines, ranges: [], all: false })
    else Object.assign(expansion, { id, lines, ranges: moveRanges(expansion.ranges, expansion.lines, lines) })
  }

  async function fetchNewVersion(chunk) {
    const id = newBlobId(chunk)
    if (!id) return null
    try {
      const res = await fetchApi('/api/blob/' + id)
      const lines = res.ok ? fileLines((await res.json()).text) : null
      if (lines && fitsDiff(chunk, lines)) return lines
    } catch {}
    unexpandable.add(id)
    return null
  }

  // Null too while a file's expansion still describes its previous version.
  function expansionOf(chunk) {
    const expansion = expansions.get(fileKey(chunk))
    return expansion && expansion.id === newBlobId(chunk) ? expansion : null
  }

  function expandChunk(chunk) {
    const expansion = expansionOf(chunk)
    if (!expansion) return chunk
    const { file, lines, ranges, all } = expansion
    return expandDiff(chunk, lines, [
      ...ranges,
      ...(all ? wholeFileRanges(chunk, lines.length) : []),
      ...commentRanges(chunk, lines, commentTargets(file))
    ])
  }

  // Gets the lines of a file's new version, unless it can't be opened or the
  // diff has moved on; returns whether the diff is still the one on the page.
  async function loadVersion(chunk, file) {
    if (expansionOf(chunk)) return true
    const lines = await fetchNewVersion(chunk)
    if (!latestDiff.includes(chunk)) return false
    // Another caller may have got here first.
    if (lines && !expansionOf(chunk)) storeVersion(chunk, file, lines)
    return true
  }

  async function expandFile(chunk, file, change) {
    if (!await loadVersion(chunk, file)) return
    const expansion = expansionOf(chunk)
    if (expansion) change(expansion)
    renderExpanded()
  }

  // --- Comments on hidden lines ---

  // Their lines show whatever else is open, so a reload or a collapse keeps
  // them in the diff.
  function commentTargets(file) {
    const drafts = [...diffContainer.querySelectorAll('.comment-input-row')].map((row) => commentInputs.get(row))
    return [...Object.values(threads), ...drafts, ...heldDrafts]
      .filter((comment) => comment && isAbout(comment, { file }))
      .map((comment) => comment.target)
  }

  // Files to search for a comment's line that the diff doesn't show, or shows
  // only a near match for.
  const searches = new Set()

  // Returns whether the file is still to be searched.
  function searchFile(file) {
    const chunk = diffIndex.get(file)?.chunk
    const id = chunk && newBlobId(chunk)
    if (!id || unexpandable.has(id) || expansionOf(chunk) || !commentTargets(file).length) return false
    if (!searches.size) queueMicrotask(runSearches)
    searches.add(file)
    return true
  }

  async function runSearches() {
    const files = [...searches]
    searches.clear()
    const found = await Promise.all(files.map(async (file) => {
      const chunk = diffIndex.get(file)?.chunk
      if (!chunk || !await loadVersion(chunk, file)) return false
      const lines = expansionOf(chunk)?.lines
      return Boolean(lines) && commentRanges(chunk, lines, commentTargets(file)).length > 0
    }))
    if (found.includes(true)) renderDiff(latestDiff)
  }

  // Whether a comment is on lines that the drawn diff hides, in a file already searched.
  function isHidden({ file, target }) {
    const entry = target && !isFixed(target) && diffIndex.get(shownPath(file))
    const lines = entry && expansionOf(entry.chunk)?.lines
    return Boolean(lines) && commentRanges(entry.shown, lines, [target]).length > 0
  }

  // The render replaces the button just pressed; its successor takes the focus.
  function renderExpanded() {
    const pressed = document.activeElement?.dataset.expand
    const held = renderDiff(latestDiff)
    if (pressed) diffContainer.querySelector(`[data-expand="${pressed}"]`)?.focus({ preventScroll: true })
    return held
  }

  const EXPAND_STEPS = {
    up: [ICON_FOLD_UP, ({ to }) => `Expand up from line ${to + 1}`],
    down: [ICON_FOLD_DOWN, ({ from }) => `Expand down from line ${from - 1}`],
    all: [ICON_UNFOLD, ({ from, to }) => from === to ? `Expand line ${from}` : `Expand lines ${from} to ${to}`]
  }

  // Each hunk's header row opens the lines hidden above it, and a row after
  // the last hunk opens the rest of the file. shown is what was drawn: chunks
  // with their opened lines.
  function addExpanders(chunks, shown) {
    for (const [i, wrapper] of fileWrappers().entries()) {
      const chunk = chunks[i]
      const file = wrapper.dataset.path
      if (unexpandable.has(newBlobId(chunk))) continue
      const expansion = expansionOf(chunk)
      const gaps = hiddenGaps(shown[i], expansion?.lines.length)
      const opened = Boolean(expansion && (expansion.all || expansion.ranges.length))
      if (!gaps.length && !opened) continue

      const headerRows = [...wrapper.querySelectorAll('.d2h-diff-tbody > tr')].filter((row) => row.querySelector('td.d2h-info'))
      for (const gap of gaps) {
        const row = headerRows[gap.hunk] ?? endRow(wrapper)
        for (const step of gap.steps) {
          const [icon, label] = EXPAND_STEPS[step]
          const btn = iconButton('mg-expand', icon, label(gap), () => {
            void expandFile(chunk, file, (exp) => { exp.ranges.push(stepRange(gap, step)) })
          })
          btn.dataset.expand = `${i}:${gap.hunk}:${step}`
          row.firstElementChild.append(btn)
        }
      }

      const open = opened && (expansion.all || !gaps.length)
      const fileBtn = iconButton('mg-expand-file', open ? ICON_FOLD : ICON_UNFOLD, open ? 'Collapse unchanged lines' : 'Expand all lines', () => {
        if (open) {
          const inside = wrapper.getBoundingClientRect().top < diffContainer.getBoundingClientRect().top
          Object.assign(expansion, { ranges: [], all: false })
          // Collapsed from among its opened lines, the file would leave the view.
          if (!renderExpanded() && inside) fileWrappers()[i].scrollIntoView({ block: 'start', behavior: 'instant' })
        } else {
          void expandFile(chunk, file, (exp) => { exp.all = true })
        }
      })
      fileBtn.dataset.expand = `${i}:file`
      wrapper.querySelector('.mg-copy-path')?.after(fileBtn)
    }
  }

  function endRow(wrapper) {
    const row = document.createElement('tr')
    row.innerHTML = '<td class="d2h-code-linenumber d2h-info"></td><td class="d2h-info"></td>'
    wrapper.querySelector('.d2h-diff-tbody').append(row)
    return row
  }

  // --- View anchoring across re-renders ---

  // What the reader is looking at, held at the same height through a diff
  // update: the box being typed in, else the line at the top of the view.
  function captureView() {
    const top = diffContainer.getBoundingClientRect().top
    const offset = (el) => el.getBoundingClientRect().top - top
    const view = { scrollTop: diffContainer.scrollTop, focus: null, line: null }

    const row = diffContainer.contains(document.activeElement) ? document.activeElement.closest('tr') : null
    if (row?.dataset.threadId) view.focus = { thread: row.dataset.threadId, offset: offset(row) }
    else if (row?.classList.contains('comment-input-row')) view.focus = { input: true, offset: offset(row) }

    const lineRow = topLineRow(top)
    const path = lineRow?.closest('.d2h-file-wrapper')?.dataset.path
    const info = lineRow && parseLineInfo(lineRow.querySelector('.d2h-code-linenumber'))
    const anchor = info && diffIndex.has(path) && createAnchor(diffIndex.get(path)[info.side].texts, info.line)
    if (anchor) view.line = { file: path, target: { side: info.side, anchor }, offset: offset(lineRow) }
    return view
  }

  // Returns whether what the reader was looking at is still there.
  function restoreView(view) {
    diffContainer.scrollTop = view.scrollTop
    const top = diffContainer.getBoundingClientRect().top
    const hold = (el, offset) => {
      if (!el?.isConnected) return false
      diffContainer.scrollTop += el.getBoundingClientRect().top - top - offset
      return true
    }
    const { focus, line } = view
    if (focus?.thread && hold(threads[focus.thread]?.el, focus.offset)) return true
    if (focus?.input && hold(document.activeElement?.closest('.comment-input-row'), focus.offset)) return true
    return Boolean(line) && hold(locateRange(line.file, line.target)?.[0], line.offset)
  }

  // Rewrapping a large diff takes too long to follow a drag, so while a panel is
  // resized, files out of view keep the height they had.
  function skipHiddenFiles(skip) {
    const view = captureView()
    const heights = Array.from(fileWrappers(), (wrapper) => wrapper.clientHeight)
    for (const [i, wrapper] of fileWrappers().entries()) {
      wrapper.style.containIntrinsicHeight = skip ? `${heights[i]}px` : ''
      wrapper.style.contentVisibility = skip ? 'auto' : ''
    }
    restoreView(view)
  }

  // The first diff line at the top of the view, under any sticky header;
  // a comment row there counts as the line above it.
  function topLineRow(top) {
    const { left, width } = diffContainer.getBoundingClientRect()
    let row = null
    // Under a drawing the diff is inert, which would hide it from the search.
    const { inert } = diffContainer
    diffContainer.inert = false
    for (const el of document.elementsFromPoint(left + width / 2, top + 1)) {
      row = el.closest('.d2h-diff-tbody > tr')
      if (row) break
    }
    diffContainer.inert = inert
    while (row && !row.querySelector('.d2h-code-linenumber')) row = row.previousElementSibling
    return row ?? null
  }

  // The page knows a file by its new path, which its wrapper carries as
  // data-path; a comment on an old line is sent with the old path.
  // path -> { wrapper, chunk, shown, oldPath, left, right }: chunk is its part of
  // the diff as sent, and shown as drawn, with its opened lines; each side holds
  // line -> text and line -> row.
  let diffIndex = new Map()
  // Old path -> new path.
  let renames = new Map()

  // The path the page knows a comment's file by, which also finds one made
  // before the file was renamed. Git sees a rename only when nothing is left at
  // the old path, so that never names another file in the diff.
  function shownPath(file) {
    return renames.get(file) ?? file
  }

  function indexDiff(chunks, shown = chunks) {
    diffIndex = new Map()
    renames = new Map()
    for (const [i, wrapper] of fileWrappers().entries()) {
      const { from, to } = filePaths(chunks[i])
      wrapper.dataset.path = to
      if (from !== to) renames.set(from, to)
      const entry = {
        wrapper,
        chunk: chunks[i],
        shown: shown[i],
        oldPath: from,
        left: { texts: new Map(), rows: new Map() },
        right: { texts: new Map(), rows: new Map() }
      }
      for (const row of wrapper.querySelectorAll('tr')) {
        const numEl = row.querySelector('.d2h-code-linenumber')
        if (!numEl) continue
        const text = row.querySelector('.d2h-code-line-ctn')?.textContent ?? ''
        const oldLine = parseInt(numEl.querySelector('.line-num1')?.textContent ?? '', 10)
        const newLine = parseInt(numEl.querySelector('.line-num2')?.textContent ?? '', 10)
        for (const [side, line] of [['left', oldLine], ['right', newLine]]) {
          if (isNaN(line)) continue
          entry[side].texts.set(line, text)
          entry[side].rows.set(line, row)
        }
      }
      diffIndex.set(to, entry)
    }
    placeCodeDrafts()
    drawings.setFiles([...diffIndex.keys(), ...renames.keys()])
  }

  // --- Change runs ---

  // Line matching pairs deletions with additions and emits each pair in turn;
  // GitHub lists a run's deletions before its additions, so reorder to match.
  function groupChangeRuns(container) {
    const kind = (row) => row.querySelector('td.d2h-del:not(.d2h-code-linenumber)') ? 'del'
      : row.querySelector('td.d2h-ins:not(.d2h-code-linenumber)') ? 'ins' : null
    for (const tbody of container.querySelectorAll('.d2h-diff-tbody')) {
      let run = []
      const flush = (before) => {
        const ordered = [...run.filter(([k]) => k === 'del'), ...run.filter(([k]) => k === 'ins')]
        if (ordered.some(([, row], i) => row !== run[i][1])) {
          for (const [, row] of ordered) tbody.insertBefore(row, before)
        }
        run = []
      }
      for (const row of [...tbody.children]) {
        const k = kind(row)
        if (k) run.push([k, row])
        else if (run.length) flush(row)
      }
      if (run.length) flush(null)
    }
  }

  // --- File headers ---

  function fileWrappers() {
    return diffContainer.querySelectorAll('.d2h-file-wrapper')
  }

  function iconButton(className, icon, title, onClick) {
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

  // GitHub's five-square summary: each colour gets its floor share of five.
  function diffStat(wrapper) {
    const adds = wrapper.querySelectorAll('td.d2h-ins:not(.d2h-code-linenumber)').length
    const dels = wrapper.querySelectorAll('td.d2h-del:not(.d2h-code-linenumber)').length
    const stat = document.createElement('span')
    stat.className = 'mg-diffstat'
    const total = adds + dels
    if (total === 0) return stat
    const green = Math.floor(5 * adds / total)
    const red = Math.floor(5 * dels / total)
    const squares = ['add', 'del', 'neutral'].flatMap((k, i) => Array([green, red, 5 - green - red][i]).fill(k))
    stat.title = `${adds} addition${adds === 1 ? '' : 's'} & ${dels} deletion${dels === 1 ? '' : 's'}`
    stat.innerHTML = `<span class="mg-diffstat-add">+${adds}</span><span class="mg-diffstat-del">-${dels}</span>` +
      `<span class="mg-diffstat-bar">${squares.map((k) => `<span class="mg-diffstat-${k}-square"></span>`).join('')}</span>`
    return stat
  }

  // A diff header's mode lines can't be mistaken for content, which starts
  // with a space, + or -.
  function modeChange(chunk) {
    const from = chunk.match(/^old mode (\d+)$/m)?.[1]
    const to = chunk.match(/^new mode (\d+)$/m)?.[1]
    return from && to ? { from, to } : null
  }

  // modes holds each file's mode change or null, in diff order, which is the
  // order diff2html draws the files.
  function buildFileHeaders(modes) {
    for (const [i, wrapper] of fileWrappers().entries()) {
      const { path } = wrapper.dataset
      const header = wrapper.querySelector('.d2h-file-name-wrapper')
      if (!header || header.querySelector('.mg-viewed-toggle')) continue
      if (modes[i]) showModeChange(wrapper, header, modes[i])

      const setCollapsed = (collapsed) => {
        wrapper.classList.toggle('mg-collapsed', collapsed)
        chevron.setAttribute('aria-expanded', String(!collapsed))
        collapsedFiles[path] = collapsed
      }
      const entry = diffIndex.get(path)
      if (entry) entry.setCollapsed = setCollapsed

      const chevron = iconButton('mg-chevron', ICON_CHEVRON, 'Collapse file', () => {
        setCollapsed(!wrapper.classList.contains('mg-collapsed'))
      })

      const copyBtn = iconButton('mg-copy-path', ICON_COPY, 'Copy file path', () => {
        copyToClipboard(path).then(() => {
          copyBtn.classList.add('mg-copied')
          setTimeout(() => copyBtn.classList.remove('mg-copied'), 1500)
        })
      })

      const viewedBtn = document.createElement('button')
      viewedBtn.type = 'button'
      viewedBtn.className = 'mg-viewed-toggle'
      // Narrow layouts hide the text, which would leave the button unnamed.
      viewedBtn.setAttribute('aria-label', 'Viewed')
      const showViewed = (viewed) => {
        viewedBtn.classList.toggle('viewed', viewed)
        viewedBtn.setAttribute('aria-pressed', String(viewed))
        viewedBtn.innerHTML = (viewed ? ICON_CHECKBOX : ICON_SQUARE) + '<span>Viewed</span>'
      }
      viewedBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        const viewed = !viewedFiles[path]
        if (viewed) viewedFiles[path] = true
        else delete viewedFiles[path]
        showViewed(viewed)
        setCollapsed(viewed)
        if (viewed) wrapper.scrollIntoView({ block: 'start', behavior: 'instant' })
      })

      const commentBtn = iconButton('mg-file-comment', ICON_COMMENT, 'Comment on file', () => {
        const diffBody = wrapper.querySelector('.d2h-diff-tbody')
        const firstRow = diffBody?.querySelector('tr:not(.mg-comment-row)')
        if (!firstRow) return
        setCollapsed(false)
        // A file's comment box sits above its first line, among its file threads.
        for (let row = firstRow.previousElementSibling; row; row = row.previousElementSibling) {
          if (row.classList.contains('comment-input-row')) return row.querySelector('textarea')?.focus()
        }
        openFileCommentInput(diffBody, firstRow, path)
      })

      header.prepend(chevron)
      header.querySelector('.d2h-file-name').after(copyBtn)
      header.append(diffStat(wrapper), viewedBtn, commentBtn)
      showViewed(Boolean(viewedFiles[path]))
      setCollapsed(Boolean(collapsedFiles[path] ?? viewedFiles[path]))
    }
  }

  function showModeChange(wrapper, header, { from, to }) {
    const label = document.createElement('span')
    label.className = 'mg-file-mode'
    label.title = 'File mode changed'
    label.textContent = `${from} \u2192 ${to}`
    header.querySelector('.d2h-file-name').after(label)
    const empty = wrapper.querySelector('.d2h-info .d2h-code-line')
    if (empty?.textContent.trim() === 'File without changes') empty.textContent = 'File mode changed'
  }

  // --- Comment input persistence across re-renders ---

  // Comment input rows -> { file, target, textarea }; target is null on a file comment.
  const commentInputs = new WeakMap()
  // Drafts whose file left the diff, restored when it returns.
  let heldDrafts = []

  function saveOpenInputs() {
    const inputs = heldDrafts
    heldDrafts = []
    diffContainer.querySelectorAll('.comment-input-row').forEach((row) => {
      const input = commentInputs.get(row)
      if (!input) return
      const { textarea } = input
      inputs.push({
        file: input.file,
        target: input.target,
        text: textarea.value,
        focused: document.activeElement === textarea,
        selection: [textarea.selectionStart, textarea.selectionEnd],
        pending: input.pending
      })
    })
    return inputs
  }

  function restoreOpenInputs(inputs) {
    for (const draft of inputs) {
      const { file, target, text, focused, selection } = draft
      const rows = target && locateRange(file, target)
      const row = rows?.at(-1)
      const top = row ? null : fileTopRow(file)
      if (!row && !top) {
        heldDrafts.push({ ...draft, focused: false })
        continue
      }
      const inputRow = createCommentInput(file, target)
      if (row) {
        inputRow.tintFrom(row)
        row.after(inputRow.el)
        inputRow.onCleanup = markCommenting(rows)
      } else {
        top.before(inputRow.el)
        if (target) inputRow.markChanged()
      }
      inputRow.restore(text, focused, selection)
      if (draft.pending) inputRow.bind(draft.pending)
    }
  }

  // --- Comment inputs ---

  function openFileCommentInput(tbody, beforeRow, file) {
    const inputRow = createCommentInput(file, null)
    tbody.insertBefore(inputRow.el, beforeRow)
    inputRow.focus()
  }

  // A line or a range of lines: target names the last line, and target.start
  // the first when there is more than one. code holds the range's text.
  function lineTarget(path, rows) {
    const lines = diffIndex.get(path)
    const point = (row) => {
      const info = parseLineInfo(row.querySelector('.d2h-code-linenumber'))
      const anchor = info && lines?.[info.side] && createAnchor(lines[info.side].texts, info.line)
      return anchor ? { side: info.side, anchor } : null
    }
    const end = point(rows.at(-1))
    if (!end) return null
    if (rows.length === 1) return end
    const start = point(rows[0])
    if (!start) return null
    return { ...end, start, code: rangeText(rows) }
  }

  function rangeText(rows) {
    return rows.map(row => row.querySelector('.d2h-code-line-ctn')?.textContent ?? '').join('\n')
  }

  // Finds a line or range target in the current diff, refreshing its anchors.
  // A range must still be whole: its ends in order within one hunk and the
  // lines between unchanged. Returns its rows, or null when it's outdated.
  function locateRange(file, target) {
    const path = shownPath(file)
    const end = placeTarget(path, target)
    if (!end) return null
    if (!target.start) return [end]
    const start = placeTarget(path, target.start)
    const rows = start && rowsBetween(start, end)
    if (!rows || rows[0] !== start || rows.at(-1) !== end) return null
    if (target.code !== undefined && rangeText(rows) !== target.code) return null
    return rows
  }

  function openCommentInput(path, rows) {
    const afterRow = rows.at(-1)
    if (afterRow.nextElementSibling?.classList.contains('comment-input-row')) return
    const target = lineTarget(path, rows)
    if (!target) return

    const inputRow = createCommentInput(path, target)
    inputRow.tintFrom(afterRow)
    afterRow.after(inputRow.el)
    inputRow.onCleanup = markCommenting(rows)
    inputRow.focus()
  }

  // The rows a placed range thread covers, for showing its range on hover.
  function threadRangeRows(thread) {
    return thread.target?.start ? locateRange(thread.file, thread.target) ?? [] : []
  }

  // A comment row spans the diff table: a gutter cell that keeps its line's
  // tint, as GitHub does, and a cell holding the card.
  function commentRow(className) {
    const tr = document.createElement('tr')
    tr.className = 'mg-comment-row ' + className
    const gutter = document.createElement('td')
    gutter.className = 'mg-row-gutter'
    const cell = document.createElement('td')
    tr.append(gutter, cell)
    return { tr, gutter, cell }
  }

  function tintGutter(gutter, row) {
    const kind = row?.querySelector('td.d2h-code-linenumber.d2h-del') ? 'del'
      : row?.querySelector('td.d2h-code-linenumber.d2h-ins') ? 'ins' : null
    gutter.className = 'mg-row-gutter' + (kind ? ' mg-row-gutter-' + kind : '')
  }

  // A commit's code has only one side.
  function lineLabel(target) {
    const label = (t) => (target.commit ? '' : t.side === 'left' ? 'L' : 'R') + t.anchor.line
    return target.start ? `lines <strong>${label(target.start)}</strong> to <strong>${label(target)}</strong>` : `line <strong>${label(target)}</strong>`
  }

  function lineName(target) {
    if (!target) return 'File'
    const { start, anchor, commit, keptAt } = target
    const lines = start ? `Lines ${start.anchor.line} to ${anchor.line}` : `Line ${anchor.line}`
    return lines + (commit ? ` at ${commit.slice(0, 7)}` : keptAt ? ` as of ${keptTime(keptAt)}` : '')
  }

  // The commented code, for the panel, which has no diff around it.
  function codeQuote({ start, code, anchor }) {
    const quoted = start ? escapeHtml(code ?? '') : `<span>${anchor.line}</span>${escapeHtml(anchor.text)}`
    return `<pre class="mg-thread-code">${quoted}</pre>`
  }

  function plainLineLabel(target) {
    return lineLabel(target).replace(/<\/?strong>/g, '')
  }

  function replyLabel(thread) {
    return 'Reply on ' + (thread.file ? thread.file + (thread.target ? ', ' + plainLineLabel(thread.target) : '') : thread.drawing ? `"${thread.drawing.title}"` : 'a general comment')
  }

  // The box for a new comment: on a line, on a file without a target, or on a
  // drawing without a file.
  function createCommentInput(file, target, { tr, gutter, cell } = commentRow('comment-input-row'), drawing = null) {
    const isFileLevel = !target
    const title = () => target ? `Add a comment on ${lineLabel(target)}` : file ? 'Comment on file' : `Comment on "${escapeHtml(drawing.title)}"`
    cell.innerHTML = `
      <div class="mg-thread mg-comment-form">
        <div class="mg-thread-header">
          <span class="mg-thread-title">${title()}</span>
        </div>
        <div class="mg-thread-body mg-form-body">
          <div class="mg-tabs">
            <button type="button" class="mg-tab selected" data-action="write">Write</button>
            <button type="button" class="mg-tab" data-action="preview">Preview</button>
          </div>
          <textarea class="mg-textarea" rows="4" placeholder="${target ? 'Leave a comment' : `Comment on this ${file ? 'file' : 'tab'}`}"></textarea>
          <div class="mg-md mg-preview hidden"></div>
          <div class="comment-input-actions">
            <span class="mg-send-state" role="status"></span>
            <button type="button" class="mg-btn" data-action="cancel">Cancel</button>
            <button type="button" class="mg-btn mg-btn-primary" data-action="submit">Comment</button>
          </div>
        </div>
      </div>
    `

    const textarea = cell.querySelector('textarea')
    const preview = cell.querySelector('.mg-preview')
    const submitBtn = cell.querySelector('[data-action="submit"]')
    // pending: the client_id of this box's submission, until the server has it.
    // changed: the commented line changed or left the diff. Its line number
    // no longer names that code, so the comment goes to the file instead.
    const input = { file, target, drawing, textarea, pending: null, changed: false }
    commentInputs.set(tr, input)
    let onCleanup = null

    function markChanged(is = true) {
      if (is === input.changed) return
      input.changed = is
      if (!is) return cell.querySelector('.mg-label-outdated').remove()
      const note = document.createElement('span')
      note.className = 'mg-label mg-label-outdated'
      note.textContent = 'Outdated'
      note.title = 'The line changed or left the diff; this sends as a file comment'
      cell.querySelector('.mg-thread-header').append(note)
    }

    // For a box on a tab's code, which isn't redrawn with the diff.
    input.follow = (moved) => {
      markChanged(!moved)
      Object.assign(target, moved)
    }

    // Away from its line, the box names the file and quotes the line.
    input.setAway = (away) => {
      cell.querySelector('.mg-thread-title').innerHTML = away
        ? `<span class="mg-thread-file">${escapeHtml(file)}</span><span>${lineName(target)}</span>` : title()
      cell.querySelector('.mg-thread-code')?.remove()
      if (away) cell.querySelector('.mg-thread-header').insertAdjacentHTML('afterend', codeQuote(target))
    }

    function cleanup() {
      discard(input.pending)
      tr.remove()
      if (onCleanup) onCleanup()
    }

    function compose(text) {
      const on = input.drawing && { drawing: input.drawing.id }
      if (!file) return { type: 'general', text, ...on }
      const path = isFixed(target) ? file : shownPath(file)
      if (isFileLevel) return { type: 'comment', file: path, line: 0, side: 'right', text }
      if (input.changed) {
        const where = target.start ? `former lines ${target.start.anchor.line} to ${target.anchor.line}` : `former line ${target.anchor.line}`
        const quoted = `On ${where}:\n\n\`\`\`\n${target.code ?? target.anchor.text}\n\`\`\`\n\n${text}`
        return { type: 'comment', file: path, line: 0, side: 'right', text: quoted }
      }
      return {
        type: 'comment', file: target.side === 'left' && !isFixed(target) ? diffIndex.get(path)?.oldPath ?? path : path,
        line: target.anchor.line, side: target.side, text, anchor: target.anchor,
        ...on,
        ...(target.commit && { commit: target.commit }),
        ...(target.base && { base: target.base }),
        ...(target.kept && { kept: true, kept_at: target.keptAt }),
        ...(target.start && { start_line: target.start.anchor.line, start_side: target.start.side, start: target.start, code: target.code })
      }
    }

    function show(entry) {
      if (entry.state === 'sent') return cleanup()
      const { locked, busy } = showSendState(cell, entry)
      textarea.readOnly = locked
      submitBtn.disabled = busy
    }

    function submitComment() {
      const text = textarea.value.trim()
      if (!text) return
      const label = file ? file + (isFileLevel ? '' : ', ' + plainLineLabel(target)) : `Comment on "${drawing.title}"`
      input.pending = submitFrom(input.pending, text, compose, label, show)
    }

    textarea.addEventListener('input', () => {
      revise(input.pending, textarea.value.trim())
      showSendState(cell, outbox.get(input.pending))
    })

    function showTab(tab) {
      for (const t of cell.querySelectorAll('.mg-tab')) t.classList.toggle('selected', t.dataset.action === tab)
      textarea.classList.toggle('hidden', tab === 'preview')
      preview.classList.toggle('hidden', tab !== 'preview')
      if (tab === 'preview') preview.innerHTML = renderMarkdown(textarea.value.trim() || '_Nothing to preview_')
      else textarea.focus()
    }

    for (const t of cell.querySelectorAll('.mg-tab')) t.addEventListener('click', () => showTab(t.dataset.action))

    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submitComment() }
      if (e.key === 'Escape') cleanup()
    })

    submitBtn.addEventListener('click', submitComment)
    cell.querySelector('[data-action="cancel"]').addEventListener('click', cleanup)

    return {
      el: tr,
      focus: () => textarea.focus(),
      tintFrom: (row) => tintGutter(gutter, row),
      markChanged,
      restore(text, focused, [start, end]) {
        textarea.value = text
        if (!focused) return
        textarea.focus()
        textarea.setSelectionRange(start, end)
      },
      // Takes over a submission made from this box before a re-render.
      bind(pending) {
        const entry = outbox.get(pending)
        if (!entry) return
        input.pending = pending
        entry.compose = compose
        entry.view = show
        show(entry)
      },
      set onCleanup(fn) { onCleanup = fn }
    }
  }

  // --- Gutter click handlers ---

  function attachGutterHandlers() {
    for (const el of diffContainer.querySelectorAll('.d2h-code-linenumber:not(.d2h-info)')) {
      el.addEventListener('pointerdown', (e) => {
        const { path } = el.closest('.d2h-file-wrapper').dataset
        if (parseLineInfo(el)) pickLines(e, el, (rows) => openCommentInput(path, rows))
      })
      el.addEventListener('click', (e) => e.stopPropagation())
    }
  }

  function parseLineInfo(lineNumEl) {
    const text = lineNumEl.textContent.trim()
    const nums = text.split(/\s+/).filter(Boolean)
    if (nums.length === 0) return null

    const row = lineNumEl.closest('tr')
    if (!row) return null
    const isDelete = row.querySelector('.d2h-del') !== null
    const isInsert = row.querySelector('.d2h-ins') !== null

    let line, side
    if (isDelete) {
      line = parseInt(nums[0], 10)
      side = 'left'
    } else if (isInsert) {
      line = nums.length > 1 ? parseInt(nums[1], 10) : parseInt(nums[0], 10)
      side = 'right'
    } else {
      line = nums.length > 1 ? parseInt(nums[1], 10) : parseInt(nums[0], 10)
      side = 'right'
    }

    if (isNaN(line)) return null
    return { line, side }
  }

  // --- Comment threads ---

  function newThread(record) {
    return {
      id: record.id,
      file: record.file,
      drawing: record.drawing,
      messages: record.messages,
      resolved: record.resolved,
      target: record.anchor ? { side: record.side, anchor: record.anchor, commit: record.commit, keptAt: record.keptAt, ...(record.start && { start: record.start, code: record.code }) } : null,
      // Its card in the diff or under a drawing, and the one a drawing's frame copies.
      el: null,
      tabEl: null,
      bubble: null,
      // Takes away the bar beside its range, which shows while the pointer is over it.
      unmark: null,
      collapsed: record.resolved,
      panelCollapsed: record.resolved,
      reply: null,
      shown: false,
      count: 0
    }
  }

  // The server keeps each thread's record: its messages and whether it is
  // resolved. Placement, collapse state and reply drafts stay in this page.
  function applyThread(record, { quiet = false } = {}) {
    const local = threads[record.id]
    const thread = local ?? newThread(record)
    // One that was put away comes back with what it already said.
    const returned = !local && !quiet && record.messages.length > 1
    const grew = record.messages.length > thread.count
    if (local && local.resolved !== record.resolved) {
      thread.collapsed = thread.panelCollapsed = record.resolved
    } else if (local && grew && !record.resolved) {
      thread.collapsed = thread.panelCollapsed = false
    }
    const agentReplied = (local || returned) && grew && record.messages.at(-1).from === 'assistant'
    thread.file = record.file
    thread.drawing = record.drawing
    // An ephemeral status keeps its place until the agent's next message.
    const status = local?.messages.find(m => m.ephemeral)
    const answered = record.messages.slice(thread.count).some(m => m.from === 'assistant')
    thread.messages = status && !answered ? record.messages.toSpliced(status.after, 0, status) : record.messages
    thread.resolved = record.resolved
    thread.count = record.messages.length
    threads[record.id] = thread
    if (!quiet) for (const commit of earlier) commit.threads = commit.threads.filter((id) => id !== thread.id)
    // One the agent starts on code waits to be found, and leaves what the reviewer is reading in place.
    const waits = !local && !returned && !quiet && Boolean(thread.file) && record.messages[0].from === 'assistant'
    const view = waits ? captureView() : null
    if (local) renderThread(thread)
    else if (!quiet && isHidden(thread)) renderDiff(latestDiff)
    else placeThread(thread)
    if (view) restoreView(view)
    if (waits && diffIndex.has(shownPath(thread.file)) && !isInTab(thread)) drawings.markDiff()
    if (quiet) return
    renderPanel()
    renderEarlier()
    if (agentReplied || (!local && !waits && (!thread.file || drawings.shown())) || (grew && thread.drawing)) reveal(thread)
  }

  // A page load, a reconnect or a commit brings the server's full set. A thread
  // being replied to stays until the reply is sent or cancelled.
  function loadThreads(records, commits) {
    earlier = commits
    const ids = new Set(records.map(r => r.id))
    for (const thread of Object.values(threads)) {
      if (ids.has(thread.id)) continue
      if (thread.reply && isPutAway(thread)) renderThread(thread)
      else dropThread(thread)
    }
    for (const record of records) applyThread(record, { quiet: true })
    renderPanel()
    renderEarlier()
  }

  // An ephemeral reply shows until the agent's final reply replaces it.
  function showReply(threadId, text, ephemeral) {
    const thread = threads[threadId]
    const message = { from: 'assistant', name: agentName, text, ephemeral, after: thread?.count ?? 0, at: Date.now() }
    if (!thread) {
      // A thread the server has no record of, such as one from before a restart.
      applyThread({ id: threadId, file: null, resolved: false, messages: [message] })
      return
    }
    thread.messages = [...thread.messages.filter(m => !m.ephemeral), message]
    thread.collapsed = thread.panelCollapsed = false
    renderThread(thread)
    renderPanel()
    reveal(thread)
  }

  // Whether the drawing on show has the thread's line.
  function isInTab(thread) {
    const tab = drawings.shown()
    return tab !== null && thread.target !== null && drawings.hasRow(tab.id, rowFinder(thread))
  }

  // Bring a thread into view when the agent answers, wherever it lives.
  function reveal(thread) {
    if (thread.where === 'drawing' && thread.drawing.id === drawings.shown()?.id) {
      thread.el.scrollIntoView({ block: 'end' })
      return
    }
    const inTab = isInTab(thread)
    if ((thread.where === 'line' || inTab) && minimized && !thread.shown) toggleThread(thread)
    if (inTab) return
    // A drawing on show covers the diff.
    if ((thread.where === 'line' || thread.where === 'file') && !drawings.shown()) return
    revealInPanel(thread)
  }

  function revealInPanel(thread) {
    openPanel()
    panelCards.get(thread.id)?.scrollIntoView({ block: 'nearest' })
  }

  // Puts a thread in the diff, or records why it can't go there: thread.where
  // is line, file, outdated (its line changed), gone (the diff doesn't have its file),
  // drawing (it's under that) or general. As on GitHub, only the panel shows
  // outdated threads.
  function placeThread(thread) {
    if (thread.drawing) {
      thread.where = 'drawing'
      if (thread.el) return
      thread.el = document.createElement('div')
      thread.el.dataset.threadId = thread.id
      thread.el.append(document.createElement('div'))
      const notes = tabNotes(thread.drawing.id)
      notes.insertBefore(thread.el, notes.querySelector('.comment-input-row'))
      renderThread(thread)
      return
    }
    thread.el?.remove()
    thread.unmark?.()
    thread.bubble?.remove()
    thread.bubble = null
    if (!thread.file) {
      thread.where = 'general'
      return
    }
    // A line of another version of the file has no place in the diff.
    const top = isFixed(thread.target) ? null : fileTopRow(thread.file)
    if (!top) {
      thread.where = 'gone'
      return
    }
    const row = thread.target && locateRange(thread.file, thread.target)?.at(-1)
    if (thread.target && !row) {
      thread.where = 'outdated'
      return
    }
    thread.where = row ? 'line' : 'file'
    if (row && minimized) {
      thread.bubble = bubble(thread)
      row.querySelector('td:not(.d2h-code-linenumber) .d2h-code-line')?.append(thread.bubble)
      if (!thread.shown) return
    }
    if (!thread.el) {
      const { tr } = commentRow('comment-thread-row')
      tr.dataset.threadId = thread.id
      tr.addEventListener('mouseenter', () => { thread.unmark = markCommenting(threadRangeRows(thread), 'mg-in-range') })
      tr.addEventListener('mouseleave', () => thread.unmark?.())
      thread.el = tr
    }
    tintGutter(thread.el.firstChild, row)
    // Attached first, so a reply box being typed in can take focus back.
    if (row) row.after(thread.el)
    else top.before(thread.el)
    renderThread(thread)
  }

  function bubbleContent({ messages }) {
    return avatar(messages[0]) + `<span>${messages.length}</span>`
  }

  // Minimized, a line's thread is a bubble at the end of the line; it opens
  // and closes the thread there.
  function bubble(thread) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'mg-bubble' + (thread.shown ? ' pressed' : '')
    btn.title = thread.shown ? 'Hide conversation' : 'Show conversation'
    btn.innerHTML = bubbleContent(thread)
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      toggleThread(thread)
    })
    return btn
  }

  function toggleThread(thread) {
    thread.shown = !thread.shown
    placeThread(thread)
    drawings.tellComments()
  }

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
  function renderMarkdown(text) {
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

  function relativeTime(at) {
    const s = Math.round((Date.now() - at) / 1000)
    if (s < 60) return 'just now'
    if (s < 3600) return `${Math.floor(s / 60)}m ago`
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`
    return new Date(at).toLocaleDateString()
  }

  setInterval(() => {
    for (const el of document.querySelectorAll('.mg-time[data-at]')) el.textContent = relativeTime(Number(el.dataset.at))
  }, 30000)

  function authorName(m) {
    return m.from === 'user' ? reviewerName : (m.name ?? agentName)
  }

  function avatar(m) {
    return `<span class="mg-avatar mg-avatar-${m.from}">${escapeHtml([...authorName(m)][0].toUpperCase())}</span>`
  }

  function renderMessage(m) {
    const time = m.at ? `<span class="mg-time" data-at="${m.at}" title="${new Date(m.at).toLocaleString()}">${relativeTime(m.at)}</span>` : ''
    return `<div class="mg-comment${m.ephemeral ? ' mg-comment-ephemeral' : ''}">` +
      `<div class="mg-comment-header">${avatar(m)}<strong>${escapeHtml(authorName(m))}</strong>${time}</div>` +
      (m.drawing
        ? `<button type="button" class="mg-btn mg-drawing-link" data-drawing="${escapeHtml(m.drawing.id)}">${ICON_DRAWING}<span>${escapeHtml(m.drawing.title)}</span></button></div>`
        : `<div class="mg-md mg-comment-body">${renderMarkdown(m.text)}</div></div>`)
  }

  // A thread as a GitHub-style card, inline in the diff or in the panel. Each
  // view collapses on its own; thread.reply holds an open reply's draft for both.
  function threadCard(thread, view) {
    const collapsedKey = view === 'panel' ? 'panelCollapsed' : 'collapsed'
    const collapsed = thread[collapsedKey]
    const card = document.createElement('div')
    card.className = 'mg-thread' + (collapsed ? ' mg-thread-collapsed' : '')
    let title
    if (view === 'inline') {
      title = thread.target ? `Comment on ${lineLabel(thread.target)}` : thread.drawing ? `Comment on "${escapeHtml(thread.drawing.title)}"` : 'Comment on file'
    } else if (view === 'earlier') {
      const name = thread.file ?? thread.drawing?.title
      title = name ? `<span class="mg-thread-file" title="${escapeHtml(name)}">${escapeHtml(name)}</span><span>${thread.file ? lineName(thread.target) : 'Tab'}</span>` : 'General comment'
    } else if (thread.file) {
      title = `<button type="button" class="mg-thread-file" data-action="jump" title="${thread.where === 'gone' ? 'Show the code' : 'Show in diff'}">${escapeHtml(thread.file)}</button>` +
        `<span>${lineName(thread.target)}</span>`
    } else {
      title = thread.drawing
        ? `<button type="button" class="mg-thread-file" data-action="jump" title="Show the tab">${escapeHtml(thread.drawing.title)}</button><span>Tab</span>`
        : 'General comment'
    }
    const code = view !== 'inline' && thread.target ? codeQuote(thread.target) : ''
    card.innerHTML =
      '<div class="mg-thread-header">' +
        `<button type="button" class="mg-icon-btn mg-chevron" data-action="collapse" aria-expanded="${!collapsed}" title="${collapsed ? 'Expand' : 'Collapse'}">${ICON_CHEVRON}</button>` +
        `<span class="mg-thread-title">${title}</span>` +
        (thread.where === 'outdated' ? '<span class="mg-label mg-label-outdated" title="The line changed or left the diff">Outdated</span>' : '') +
        (view === 'panel' && thread.where === 'gone' && !isFixed(thread.target) ? '<span class="mg-label" title="The file is not in the diff">Not in diff</span>' : '') +
        (thread.resolved ? '<span class="mg-label">Resolved</span>' : '') +
        (view === 'inline' && minimized && thread.target ? `<button type="button" class="mg-icon-btn mg-thread-minimize" data-action="minimize" title="Minimize to a bubble">${ICON_FOLD}</button>` : '') +
      '</div>' +
      '<div class="mg-thread-body">' + code + thread.messages.map(renderMessage).join('') +
        (unseen.has(thread.id) && !thread.resolved
          ? `<div class="mg-thread-unseen">${ICON_CLOCK}<span>The agent hasn't picked this up yet. If it isn't busy, ask it to check marginalia.</span></div>` : '') +
        '<div class="mg-thread-reply"></div>' +
      '</div>' +
      (view === 'earlier' || isPutAway(thread) ? ''
        : `<div class="mg-thread-footer"><button type="button" class="mg-btn" data-action="resolve">${thread.resolved ? 'Unresolve conversation' : 'Resolve conversation'}</button></div>`)

    const rerender = () => {
      renderThread(thread)
      if (view !== 'earlier') renderPanel()
    }
    card.querySelector('.mg-chevron').addEventListener('click', () => {
      thread[collapsedKey] = !collapsed
      rerender()
    })
    card.querySelector('[data-action="resolve"]')?.addEventListener('click', () => {
      send({ type: 'resolve', thread_id: thread.id, resolved: !thread.resolved })
    })
    card.querySelector('[data-action="jump"]')?.addEventListener('click', () => showThread(thread))
    card.querySelector('[data-action="minimize"]')?.addEventListener('click', () => toggleThread(thread))

    const replyEl = card.querySelector('.mg-thread-reply')
    if (thread.reply == null) {
      const trigger = document.createElement('button')
      trigger.type = 'button'
      trigger.className = 'mg-reply-trigger'
      trigger.dataset.action = 'write'
      trigger.textContent = 'Write a reply'
      trigger.addEventListener('click', () => {
        if (view === 'earlier') return replyToEarlier(thread)
        thread.reply = { text: '', view }
        rerender()
      })
      replyEl.append(trigger)
      return card
    }

    // One reply box per thread, in the view it was opened in; the other view
    // offers to bring it over, text and caret intact.
    if (thread.reply.view !== view) {
      const move = document.createElement('button')
      move.type = 'button'
      move.className = 'mg-reply-trigger mg-reply-elsewhere'
      move.dataset.action = 'write'
      move.textContent = thread.reply.view === 'panel' ? 'Replying in the Comments panel. Continue here' : `Replying ${thread.target ? 'beside the line' : `in the ${thread.drawing ? 'tab' : 'diff'}`}. Continue here`
      move.addEventListener('click', () => {
        thread.reply.view = view
        rerender()
      })
      replyEl.append(move)
      return card
    }

    replyEl.innerHTML = '<textarea rows="3" class="mg-textarea thread-reply-input" placeholder="Write a reply"></textarea>' +
      '<div class="comment-input-actions">' +
        '<span class="mg-send-state" role="status"></span>' +
        '<button type="button" class="mg-btn" data-action="cancel">Cancel</button>' +
        '<button type="button" class="mg-btn mg-btn-primary" data-action="reply">Reply</button>' +
      '</div>'
    const input = replyEl.querySelector('textarea')
    const replyBtn = replyEl.querySelector('[data-action="reply"]')
    input.value = thread.reply.text
    const { locked, busy } = showSendState(replyEl, outbox.get(thread.reply.pending))
    input.readOnly = locked
    replyBtn.disabled = busy
    // A re-render rebuilds the box; the caret goes back where it was.
    const keep = () => {
      if (!thread.reply) return
      thread.reply.text = input.value
      thread.reply.caret = [input.selectionStart, input.selectionEnd]
      revise(thread.reply.pending, input.value.trim())
      showSendState(replyEl, outbox.get(thread.reply.pending))
    }
    for (const type of ['input', 'keyup', 'mouseup', 'select']) input.addEventListener(type, keep)
    const close = () => {
      discard(thread.reply?.pending)
      thread.reply = null
      if (isPutAway(thread)) {
        dropThread(thread)
        renderEarlier()
      }
      rerender()
    }
    const sendReply = () => {
      const text = input.value.trim()
      if (!text) return
      const compose = (t) => ({ type: 'thread_reply', thread_id: thread.id, text: t })
      thread.reply.pending = submitFrom(thread.reply.pending, text, compose, replyLabel(thread), (entry) => {
        if (entry.state === 'sent' && thread.reply?.pending === entry.id) thread.reply = null
        rerender()
      })
    }
    replyBtn.addEventListener('click', sendReply)
    replyEl.querySelector('[data-action="cancel"]').addEventListener('click', close)
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendReply() }
      if (e.key === 'Escape' && !input.value.trim()) close()
    })
    return card
  }

  // Replaces host's card, keeping the reply box focused if it was.
  function mountCard(thread, view, host) {
    const focused = document.activeElement?.classList.contains('thread-reply-input') && host.contains(document.activeElement)
    const card = threadCard(thread, view)
    host.replaceChildren(card)
    if (focused || thread.reply?.view === view) {
      const input = card.querySelector('.thread-reply-input')
      if (input && (focused || document.activeElement === document.body || !document.activeElement)) {
        input.focus()
        if (thread.reply.caret) input.setSelectionRange(...thread.reply.caret)
      }
    }
  }

  function renderThread(thread) {
    if (thread.where === 'earlier') return mountCard(thread, 'earlier', thread.el)
    if (thread.bubble) {
      const fresh = bubble(thread)
      thread.bubble.replaceWith(fresh)
      thread.bubble = fresh
    }
    if (thread.el) mountCard(thread, 'inline', thread.el.lastChild)
    if (thread.tabEl) mountCard(thread, 'inline', thread.tabEl)
  }

  // Whether comments reach the agent, as the server sees it.
  function showPickup({ ask = false, unseen: ids = [] } = {}) {
    askNotice.classList.toggle('hidden', !ask)
    const before = unseen
    unseen = new Set(ids)
    const changed = Object.values(threads).filter(({ id }) => before.has(id) !== unseen.has(id))
    if (changed.length === 0) return
    const view = captureView()
    for (const thread of changed) renderThread(thread)
    renderPanel()
    restoreView(view)
  }

  function reinjectThreads() {
    for (const thread of Object.values(threads)) placeThread(thread)
    renderPanel()
  }

  // Goes to a thread in the diff, or for a file outside it, to a drawing that shows the line.
  function showThread(thread) {
    if (thread.where === 'drawing') {
      drawings.open(thread.drawing.id)
      thread.collapsed = false
      renderThread(thread)
      reveal(thread)
      uncoverStage()
      return
    }
    if (thread.where === 'gone' && thread.target) {
      thread.collapsed = false
      if (minimized && !thread.shown) toggleThread(thread)
      renderThread(thread)
      drawings.showRow(rowFinder(thread))
      uncoverStage()
    }
    if (thread.where !== 'line' && thread.where !== 'file') return
    if (minimized && !thread.shown) {
      thread.shown = true
      placeThread(thread)
    }
    drawings.show(null)
    // Opening the file leaves its Viewed mark alone.
    diffIndex.get(shownPath(thread.file))?.setCollapsed?.(false)
    thread.collapsed = false
    renderThread(thread)
    thread.el?.scrollIntoView({ block: 'center', behavior: 'instant' })
    uncoverStage()
  }

  // Over most of the diff, the panel would hide what it was used to jump to.
  function uncoverStage() {
    const uncovered = commentsPanel.getBoundingClientRect().left - diffContainer.getBoundingClientRect().left
    if (commentsPanel.classList.contains('mg-over') && uncovered < 320) closePanel()
  }

  function fileTopRow(file) {
    return diffIndex.get(shownPath(file))?.wrapper.querySelector('.d2h-diff-tbody tr') ?? null
  }

  // Find a line target in the current diff and refresh its anchor there.
  // Returns the row, or null when the line changed or left the diff.
  function placeTarget(path, target) {
    const lines = diffIndex.get(path)?.[target.side]
    if (!lines) return null
    const found = locateAnchor(target.anchor, lines.texts)
    // Until the file is searched, a near match may stand in for a hidden line,
    // and mustn't replace its anchor.
    const provisional = found?.fuzz !== 0 && searchFile(path)
    if (!found) return null
    if (!provisional) target.anchor = createAnchor(lines.texts, found.line)
    return lines.rows.get(found.line)
  }

  // --- Comments panel ---

  const panelCards = new Map()
  let panelFilter = 'unresolved'
  let minimized = localStorage.getItem('marginalia-minimize') === '1'

  commentsToggle.insertAdjacentHTML('afterbegin', ICON_DISCUSSION)
  minimizeToggle.innerHTML = ICON_FOLD
  document.getElementById('comments-close').innerHTML = ICON_X

  function renderPanel() {
    // In the order they were started, as the server sends them.
    const all = Object.values(threads)
    const unresolved = all.filter(t => !t.resolved)
    commentsCount.textContent = unresolved.length || ''
    renderTree()
    drawings.tellComments()
    commentsToggle.title = `${unresolved.length} unresolved conversation${unresolved.length === 1 ? '' : 's'}`
    if (commentsPanel.classList.contains('hidden')) return

    for (const seg of commentsPanel.querySelectorAll('.mg-segment')) {
      seg.classList.toggle('selected', seg.dataset.filter === panelFilter)
      seg.querySelector('.mg-counter').textContent = seg.dataset.filter === 'all' ? all.length : unresolved.length
    }
    // A box being written in stays, even in a resolved thread.
    const shown = panelFilter === 'all' ? all : all.filter(t => !t.resolved || t.reply?.view === 'panel')
    commentsPanel.querySelector('.mg-panel-summary').textContent =
      all.length ? `Showing ${shown.length} of ${all.length} conversation${all.length === 1 ? '' : 's'}` : ''

    const active = document.activeElement
    const focusId = active?.classList.contains('thread-reply-input') && commentsList.contains(active)
      ? active.closest('[data-thread-id]')?.dataset.threadId
      : null
    panelCards.clear()
    for (const el of [...commentsList.children]) if (!commentInputs.has(el)) el.remove()
    // Boxes left from a review that restarted stay last. Moving one would lose the caret.
    const box = commentsList.firstElementChild
    for (const thread of shown) {
      const wrap = document.createElement('div')
      wrap.dataset.threadId = thread.id
      commentsList.insertBefore(wrap, box)
      mountCard(thread, 'panel', wrap)
      panelCards.set(thread.id, wrap)
    }
    if (focusId) panelCards.get(focusId)?.querySelector('.thread-reply-input')?.focus()
    if (!shown.length && !box) {
      const empty = document.createElement('p')
      empty.className = 'mg-panel-empty'
      empty.textContent = all.length ? 'No unresolved conversations' : earlier.length ? 'No conversations on these changes' : 'No conversations yet'
      commentsList.append(empty)
    }
  }

  // --- Earlier threads ---

  // The commits that threads were put away with, latest first, each with their
  // IDs. The threads themselves are fetched when their commit is opened.
  let earlier = []

  function isPutAway({ id }) {
    return earlier.some((commit) => commit.threads.includes(id))
  }

  function renderEarlier() {
    const commits = earlier
      .map((commit) => ({ ...commit, threads: commit.threads.filter((id) => !threads[id]) }))
      .filter((commit) => commit.threads.length)
    const count = commits.reduce((sum, commit) => sum + commit.threads.length, 0)
    earlierFold.classList.toggle('hidden', !count)
    earlierFold.querySelector('.mg-counter').textContent = count

    const folds = new Map([...earlierCommits.children].map((fold) => [fold.dataset.commit, fold]))
    earlierCommits.replaceChildren(...commits.map((commit) => {
      const fold = folds.get(commit.hash) ?? commitFold(commit)
      const ids = commit.threads.join()
      if (fold.dataset.threads !== ids) {
        fold.dataset.threads = ids
        fold.querySelector('.mg-counter').textContent = commit.threads.length
        if (fold.open) void showEarlier(fold)
      }
      return fold
    }))
  }

  function commitFold({ hash, subject }) {
    const fold = document.createElement('details')
    fold.className = 'mg-fold'
    fold.dataset.commit = hash
    fold.innerHTML = `<summary title="${escapeHtml(subject)}">${ICON_CHEVRON}<span class="mg-commit-subject">${escapeHtml(subject)}</span>` +
      `<span class="mg-commit-hash">${hash.slice(0, 7)}</span><span class="mg-counter"></span></summary><div class="mg-earlier-threads"></div>`
    fold.addEventListener('toggle', () => { if (fold.open) void showEarlier(fold) })
    return fold
  }

  async function showEarlier(fold) {
    const list = fold.querySelector('.mg-earlier-threads')
    const ids = fold.dataset.threads
    let records
    try {
      const res = await fetchApi(`/api/earlier/${fold.dataset.commit}`)
      if (!res.ok) throw new Error(res.statusText)
      records = (await res.json()).threads
    } catch {
      list.textContent = "Couldn't load these. Close this and open it again to retry."
      return
    }
    // More were put away, or one came back, since this was asked for.
    if (fold.dataset.threads !== ids) return
    list.replaceChildren(...records.filter(({ id }) => !threads[id]).map((record) => {
      const thread = Object.assign(newThread(record), { where: 'earlier', el: document.createElement('div') })
      renderThread(thread)
      return thread.el
    }))
  }

  // Back to the list to be answered. The server brings it back for good once the reply is sent.
  function replyToEarlier(thread) {
    // Its card is only a copy, and stays there until the list is loaded again.
    const shown = threads[thread.id]
    if (shown) {
      shown.reply ??= { text: '', view: 'panel' }
      renderThread(shown)
      renderPanel()
      return revealInPanel(shown)
    }
    Object.assign(thread, { el: null, count: thread.messages.length, reply: { text: '', view: 'panel' }, panelCollapsed: false })
    threads[thread.id] = thread
    placeThread(thread)
    renderPanel()
    renderEarlier()
    revealInPanel(thread)
  }

  earlierFold.firstElementChild.insertAdjacentHTML('afterbegin', ICON_CHEVRON)
  earlierFold.addEventListener('toggle', () => {
    if (!earlierFold.open) return
    // The latest is the likeliest to be wanted.
    if (!earlierCommits.querySelector('[open]')) earlierCommits.firstElementChild.open = true
    earlierFold.scrollIntoView({ block: 'start' })
  })

  function openPanel() {
    if (!commentsPanel.classList.contains('hidden')) return
    commentsPanel.classList.remove('hidden')
    commentsToggle.setAttribute('aria-pressed', 'true')
    localStorage.setItem('marginalia-panel', '1')
    renderPanel()
  }

  function closePanel() {
    commentsPanel.classList.add('hidden')
    commentsToggle.setAttribute('aria-pressed', 'false')
    localStorage.removeItem('marginalia-panel')
  }

  commentsToggle.addEventListener('click', () => {
    if (commentsPanel.classList.contains('hidden')) openPanel()
    else closePanel()
  })
  document.getElementById('comments-close').addEventListener('click', closePanel)
  for (const seg of commentsPanel.querySelectorAll('.mg-segment')) {
    seg.addEventListener('click', () => {
      panelFilter = seg.dataset.filter
      renderPanel()
    })
  }
  if (localStorage.getItem('marginalia-panel') === '1') openPanel()

  function showMinimized() {
    minimizeToggle.setAttribute('aria-pressed', String(minimized))
    minimizeToggle.title = minimized ? 'Show comments in the diff' : 'Minimize comments'
  }

  minimizeToggle.addEventListener('click', () => {
    minimized = !minimized
    if (minimized) localStorage.setItem('marginalia-minimize', '1')
    else localStorage.removeItem('marginalia-minimize')
    for (const thread of Object.values(threads)) thread.shown = false
    showMinimized()
    reinjectThreads()
  })
  showMinimized()

  // --- Permission relay ---

  function showPermission(msg) {
    pendingPermission = msg.request_id
    permissionText.textContent = `Claude wants to run ${msg.tool_name}: ${msg.description}`
    permissionBar.classList.remove('hidden')
  }

  function dismissPermission() {
    if (!pendingPermission) return
    pendingPermission = null
    permissionBar.classList.add('hidden')
  }

  permissionApprove.addEventListener('click', () => {
    if (!pendingPermission) return
    send({ type: 'permission_verdict', request_id: pendingPermission, behavior: 'allow' })
    permissionBar.classList.add('hidden')
    pendingPermission = null
  })

  permissionDeny.addEventListener('click', () => {
    if (!pendingPermission) return
    send({ type: 'permission_verdict', request_id: pendingPermission, behavior: 'deny' })
    permissionBar.classList.add('hidden')
    pendingPermission = null
  })

  // --- General comments ---

  let generalPending = null

  function sendGeneral() {
    const text = generalInput.value.trim()
    if (!text) return
    generalPending = submitFrom(generalPending, text, (t) => ({ type: 'general', text: t }), 'General comment', (entry) => {
      if (entry.id !== generalPending) return
      if (entry.state === 'sent') {
        generalPending = null
        generalInput.value = ''
      }
      const { locked, busy } = showSendState(chatToggle, entry)
      generalInput.readOnly = locked
      generalSend.disabled = busy
    })
  }

  generalInput.addEventListener('input', () => {
    revise(generalPending, generalInput.value.trim())
    showSendState(chatToggle, outbox.get(generalPending))
  })

  // Leaving would lose what the server doesn't have yet, Copy unsent included.
  window.addEventListener('beforeunload', (e) => {
    const drafts = [...document.querySelectorAll('.comment-input-row textarea, .thread-reply-input')]
    const unsaved = outbox.size > 0 || generalInput.value.trim() || heldDrafts.some((draft) => draft.text.trim()) ||
      drafts.some((t) => t.value.trim()) || Object.values(threads).some((thread) => thread.reply?.text.trim())
    if (unsaved) e.preventDefault()
  })

  generalSend.addEventListener('click', sendGeneral)
  generalInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      sendGeneral()
    }
  })

  // --- Util ---

  function escapeHtml(str) {
    const div = document.createElement('div')
    div.textContent = str
    return div.innerHTML
  }

  function copyToClipboard(text) {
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
})()
