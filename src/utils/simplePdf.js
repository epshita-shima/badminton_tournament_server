const PAGE_WIDTH = 841.89
const PAGE_HEIGHT = 595.28
const MARGIN = 32
const CELL_PADDING = 3
const TABLE_FONT_SIZE = 7
const SUBTITLE_FONT_SIZE = 8.5
const LINE_HEIGHT = 9
const FOOTER_SPACE = 28

const CHARCOAL = '0.12 0.14 0.16'
const ORANGE = '0.91 0.29 0.21'
const GOLD = '0.90 0.73 0.29'
const ROW_ALT = '0.98 0.96 0.94'
const GRID = '0.78 0.76 0.73'
const MUTED = '0.35 0.37 0.40'

// Standard Helvetica advance widths (per 1000 units) for character codes 32-126.
const HELVETICA_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556,
  556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334,
  260, 334, 584,
]

// WinAnsi codes for common punctuation that sits outside Latin-1.
const WIN_ANSI_CODES = {
  '\u20AC': 0x80,
  '\u2026': 0x85,
  '\u2018': 0x91,
  '\u2019': 0x92,
  '\u201C': 0x93,
  '\u201D': 0x94,
  '\u2022': 0x95,
  '\u2013': 0x96,
  '\u2014': 0x97,
}

function toWinAnsi(value) {
  return Array.from(String(value ?? ''), (character) => {
    if (WIN_ANSI_CODES[character]) {
      return String.fromCharCode(WIN_ANSI_CODES[character])
    }
    const code = character.codePointAt(0)
    if (code === 10 || (code >= 32 && code <= 126) || (code >= 160 && code <= 255)) {
      return character
    }
    return code < 32 ? ' ' : '?'
  }).join('')
}

function escapePdfText(value) {
  return value.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
}

function textWidth(text, fontSize) {
  let units = 0
  for (const character of text) {
    units += HELVETICA_WIDTHS[character.charCodeAt(0) - 32] ?? 722
  }
  return (units / 1000) * fontSize
}

function splitLongWord(word, maxWidth, fontSize) {
  const parts = []
  let current = ''
  for (const character of word) {
    if (current && textWidth(current + character, fontSize) > maxWidth) {
      parts.push(current)
      current = character
    } else {
      current += character
    }
  }
  parts.push(current)
  return parts
}

function wrapText(text, maxWidth, fontSize) {
  const lines = []
  for (const paragraph of toWinAnsi(text).split('\n')) {
    let current = ''
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = current ? `${current} ${word}` : word
      if (textWidth(next, fontSize) <= maxWidth) {
        current = next
        continue
      }
      if (current) {
        lines.push(current)
      }
      const parts = splitLongWord(word, maxWidth, fontSize)
      current = parts.pop()
      lines.push(...parts)
    }
    lines.push(current)
  }
  return lines
}

/**
 * Builds a landscape A4 table that repeats its title and header on every page.
 *
 * Columns: { key, label, weight, group?, align?, value? }
 * - Adjacent columns with the same `group` share a heading above their labels.
 * - `value(row)` may return text, or { text, span } to merge following columns.
 */
export function buildTablePdf({ title, subtitleLines = [], columns, rows, grid = false, footerLabel = '' }) {
  const usableWidth = PAGE_WIDTH - MARGIN * 2
  const totalWeight = columns.reduce((sum, column) => sum + column.weight, 0)
  const widths = columns.map((column) => (column.weight / totalWeight) * usableWidth)
  const offsets = widths.map((_, index) => MARGIN + widths.slice(0, index).reduce((sum, width) => sum + width, 0))
  const headerLines = columns.map((column, index) =>
    wrapText(column.label, widths[index] - CELL_PADDING * 2, TABLE_FONT_SIZE),
  )
  const headerRowCount = Math.max(...columns.map((column, index) => headerLines[index].length + (column.group ? 1 : 0)))
  const headerHeight = headerRowCount * LINE_HEIGHT + 8
  const wrappedSubtitles = subtitleLines.flatMap((line) => wrapText(line, usableWidth, SUBTITLE_FONT_SIZE))
  const pages = []
  let commands = []
  let y = PAGE_HEIGHT - MARGIN

  function drawText(text, x, baseline, fontSize, color = CHARCOAL) {
    commands.push(`${color} rg`)
    commands.push(`BT /F1 ${fontSize} Tf`)
    commands.push(`1 0 0 1 ${x.toFixed(2)} ${baseline.toFixed(2)} Tm (${escapePdfText(text)}) Tj ET`)
  }

  function drawCellText(text, x, width, baseline, align, color = CHARCOAL) {
    const start =
      align === 'center' ? x + (width - textWidth(text, TABLE_FONT_SIZE)) / 2 : x + CELL_PADDING
    drawText(text, start, baseline, TABLE_FONT_SIZE, color)
  }

  function startPage() {
    commands = []
    y = PAGE_HEIGHT - MARGIN
    commands.push(`${ORANGE} rg`)
    commands.push(`${MARGIN} ${(PAGE_HEIGHT - 18).toFixed(2)} ${usableWidth} 3 re f`)
    commands.push(`${GOLD} rg`)
    commands.push(`${MARGIN} ${(PAGE_HEIGHT - 21).toFixed(2)} ${usableWidth} 1.2 re f`)
    y = PAGE_HEIGHT - 36
    drawText(toWinAnsi(title), MARGIN, y, 13, CHARCOAL)
    y -= 16
    for (const line of wrappedSubtitles) {
      drawText(line, MARGIN, y, SUBTITLE_FONT_SIZE, MUTED)
      y -= 11
    }
    y -= 8
    drawHeader()
  }

  function drawHeader() {
    commands.push(`${CHARCOAL} RG ${CHARCOAL} rg`)
    commands.push(`${MARGIN} ${y + 12 - headerHeight} ${usableWidth} ${headerHeight} re f`)
    columns.forEach((column, index) => {
      if (column.group && columns[index - 1]?.group !== column.group) {
        let groupWidth = 0
        for (let next = index; columns[next]?.group === column.group; next += 1) {
          groupWidth += widths[next]
        }
        drawCellText(toWinAnsi(column.group), offsets[index], groupWidth, y, 'center', '1 1 1')
      }
      const firstLine = y - (column.group ? LINE_HEIGHT : 0)
      headerLines[index].forEach((line, lineIndex) => {
        drawCellText(line, offsets[index], widths[index], firstLine - lineIndex * LINE_HEIGHT, column.align, '1 1 1')
      })
    })
    y -= headerHeight
  }

  function ensureSpace(needed) {
    if (y - needed < MARGIN + FOOTER_SPACE) {
      pages.push(commands)
      startPage()
    }
  }

  function layoutRow(row) {
    const cells = []
    for (let index = 0; index < columns.length; ) {
      const column = columns[index]
      const value = column.value ? column.value(row) : row[column.key]
      const isMerged = value !== null && typeof value === 'object'
      const span = isMerged ? value.span : 1
      const width = widths.slice(index, index + span).reduce((sum, item) => sum + item, 0)
      cells.push({
        x: offsets[index],
        width,
        align: column.align,
        lines: wrapText(isMerged ? value.text : value, width - CELL_PADDING * 2, TABLE_FONT_SIZE),
      })
      index += span
    }
    return cells
  }

  startPage()

  rows.forEach((row, rowIndex) => {
    const cells = layoutRow(row)
    const lineCount = Math.max(...cells.map((cell) => cell.lines.length), 1)
    const rowHeight = lineCount * LINE_HEIGHT + 7
    ensureSpace(rowHeight)
    const rowBottom = y - rowHeight + 10

    if (rowIndex % 2 === 0) {
      commands.push(`${ROW_ALT} rg`)
      commands.push(`${MARGIN} ${rowBottom} ${usableWidth} ${rowHeight} re f`)
    }

    if (grid) {
      commands.push(`0.4 w ${GRID} RG`)
      cells.forEach((cell) => {
        commands.push(`${cell.x.toFixed(2)} ${rowBottom.toFixed(2)} ${cell.width.toFixed(2)} ${rowHeight} re S`)
      })
    }

    for (const cell of cells) {
      cell.lines.forEach((line, lineIndex) => {
        drawCellText(line, cell.x, cell.width, y - lineIndex * LINE_HEIGHT, cell.align)
      })
    }
    y -= rowHeight
  })

  pages.push(commands)

  const objects = []
  objects.push('<< /Type /Catalog /Pages 2 0 R >>')
  const pageIds = pages.map((_, index) => 3 + index * 2)
  objects.push(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`)

  const footerName = toWinAnsi(footerLabel || title)
  pages.forEach((pageCommands, index) => {
    const contentId = 4 + index * 2
    const footer = [
      `${GOLD} rg`,
      `${MARGIN} 22 ${usableWidth} 0.8 re f`,
      `${MUTED} rg`,
      'BT /F1 8 Tf',
      `1 0 0 1 ${MARGIN} 12 Tm (${escapePdfText(footerName)}) Tj ET`,
      'BT /F1 8 Tf',
      `1 0 0 1 ${(PAGE_WIDTH - MARGIN - 70).toFixed(2)} 12 Tm (Page ${index + 1} of ${pages.length}) Tj ET`,
    ]
    const stream = [...pageCommands, ...footer].join('\n')
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${3 + pages.length * 2} 0 R >> >> >>`,
    )
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
  })

  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')

  // Every character is a single WinAnsi byte, so string lengths equal byte offsets.
  let pdf = '%PDF-1.4\n'
  const objectOffsets = [0]
  objects.forEach((object, index) => {
    objectOffsets.push(pdf.length)
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xrefStart = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n`
  pdf += '0000000000 65535 f \n'
  for (let index = 1; index < objectOffsets.length; index += 1) {
    pdf += `${String(objectOffsets[index]).padStart(10, '0')} 00000 n \n`
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`
  return Buffer.from(pdf, 'latin1')
}
