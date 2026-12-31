const PAGE_WIDTH = 841.89
const PAGE_HEIGHT = 595.28
const MARGIN = 28

function escapePdfText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
}

function wrapText(text, maxChars) {
  const source = String(text ?? '')
  if (source.length <= maxChars) {
    return [source]
  }

  const words = source.split(/\s+/)
  const lines = []
  let current = ''
  for (const word of words) {
    const next = current ? `${current} ${word}` : word
    if (next.length > maxChars && current) {
      lines.push(current)
      current = word
    } else {
      current = next
    }
  }
  if (current) {
    lines.push(current)
  }
  return lines.length ? lines : ['']
}

export function buildTablePdf({ title, subtitleLines = [], columns, rows }) {
  const usableWidth = PAGE_WIDTH - MARGIN * 2
  const totalWeight = columns.reduce((sum, column) => sum + column.weight, 0)
  const widths = columns.map((column) => (column.weight / totalWeight) * usableWidth)
  const pages = []
  let commands = []
  let y = PAGE_HEIGHT - MARGIN

  function startPage() {
    commands = []
    y = PAGE_HEIGHT - MARGIN
    commands.push('BT /F1 14 Tf')
    commands.push(`1 0 0 1 ${MARGIN} ${y} Tm (${escapePdfText(title)}) Tj ET`)
    y -= 18
    for (const line of subtitleLines) {
      commands.push('BT /F1 9 Tf')
      commands.push(`1 0 0 1 ${MARGIN} ${y} Tm (${escapePdfText(line)}) Tj ET`)
      y -= 12
    }
    y -= 6
    drawHeader()
  }

  function drawHeader() {
    let x = MARGIN
    commands.push('0.15 0.16 0.22 RG 0.15 0.16 0.22 rg')
    commands.push(`${MARGIN} ${y - 4} ${usableWidth} 16 re f`)
    commands.push('1 1 1 rg')
    columns.forEach((column, index) => {
      commands.push('BT /F1 7 Tf')
      commands.push(`1 0 0 1 ${x + 2} ${y} Tm (${escapePdfText(column.label)}) Tj ET`)
      x += widths[index]
    })
    commands.push('0 0 0 rg')
    y -= 16
  }

  function ensureSpace(needed) {
    if (y - needed < MARGIN + 18) {
      pages.push(commands)
      startPage()
    }
  }

  startPage()

  rows.forEach((row, rowIndex) => {
    const cellLines = columns.map((column, index) => {
      const maxChars = Math.max(4, Math.floor(widths[index] / 4.1))
      return wrapText(row[column.key], maxChars)
    })
    const lineCount = Math.max(...cellLines.map((lines) => lines.length), 1)
    const rowHeight = lineCount * 9 + 6
    ensureSpace(rowHeight)

    if (rowIndex % 2 === 0) {
      commands.push('0.95 0.95 0.96 rg')
      commands.push(`${MARGIN} ${y - rowHeight + 10} ${usableWidth} ${rowHeight} re f`)
      commands.push('0 0 0 rg')
    }

    let x = MARGIN
    columns.forEach((column, index) => {
      cellLines[index].forEach((line, lineIndex) => {
        commands.push('BT /F1 7 Tf')
        commands.push(`1 0 0 1 ${x + 2} ${y - lineIndex * 9} Tm (${escapePdfText(line)}) Tj ET`)
      })
      x += widths[index]
    })
    y -= rowHeight
  })

  pages.push(commands)

  const objects = []
  objects.push('<< /Type /Catalog /Pages 2 0 R >>')
  const pageIds = pages.map((_, index) => 3 + index * 2)
  objects.push(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`)

  pages.forEach((pageCommands, index) => {
    const contentId = 4 + index * 2
    const footer = [
      'BT /F1 8 Tf',
      `1 0 0 1 ${MARGIN} 16 Tm (Page ${index + 1} of ${pages.length}) Tj ET`,
    ]
    const stream = [...pageCommands, ...footer].join('\n')
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${3 + pages.length * 2} 0 R >> >> >>`,
    )
    objects.push(`<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream`)
  })

  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')

  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf, 'utf8'))
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xrefStart = Buffer.byteLength(pdf, 'utf8')
  pdf += `xref\n0 ${objects.length + 1}\n`
  pdf += '0000000000 65535 f \n'
  for (let index = 1; index < offsets.length; index += 1) {
    pdf += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`
  return Buffer.from(pdf, 'utf8')
}
