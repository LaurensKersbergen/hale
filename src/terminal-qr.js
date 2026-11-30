// Draws a QR matrix with two modules per character: dark on white, whatever the colours of the terminal are.
export function qrBlock(matrix) {
  const quiet = 4;
  const size = matrix.length + quiet * 2;
  const dark = (x, y) => matrix[y - quiet]?.[x - quiet] === true;
  const lines = [];
  for (let y = 0; y < size; y += 2) {
    let line = '';
    for (let x = 0; x < size; x++) line += dark(x, y) ? (dark(x, y + 1) ? '█' : '▀') : dark(x, y + 1) ? '▄' : ' ';
    lines.push(`  \x1b[38;5;16;48;5;231m${line}\x1b[0m`);
  }
  return lines.join('\n');
}
