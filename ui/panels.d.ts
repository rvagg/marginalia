export interface PanelLayout {
  width: number
  min: number
  max: number
  /** Whether the panel slides over the diff rather than sitting beside it. */
  over: boolean
}

/** Fits the file tree and Comments panel into a page `room` wide. A null tree is closed. */
export function layOutPanels(
  room: number,
  wanted?: { tree?: number | null | undefined, comments?: number | undefined }
): { tree: PanelLayout, comments: PanelLayout }
