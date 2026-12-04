/* Minimal Code 128 (set B) barcode generator -> SVG. Readable by any standard USB barcode scanner. */
(function (root) {
  const P = ['212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412', '211214', '211232', '2331112'];
  const START_B = 104; const STOP = 106;

  function encode(text) {
    const s = String(text);
    const codes = [START_B];
    for (const ch of s) {
      const c = ch.charCodeAt(0);
      if (c < 32 || c > 126) throw new Error('Barcode supports plain letters, numbers and symbols only');
      codes.push(c - 32);
    }
    let sum = START_B;
    for (let i = 1; i < codes.length; i += 1) sum += codes[i] * i;
    codes.push(sum % 103, STOP);
    return codes.map((c) => P[c]).join('');
  }

  // returns an SVG string; height in px, module (narrowest bar) width in px
  function svg(text, { height = 50, module = 2, showText = true, fontSize = 12 } = {}) {
    const widths = encode(text);
    const quiet = 10 * module;
    let x = quiet; let bars = '';
    for (let i = 0; i < widths.length; i += 1) {
      const w = Number(widths[i]) * module;
      if (i % 2 === 0) bars += `<rect x="${x}" y="0" width="${w}" height="${height}"/>`;
      x += w;
    }
    const total = x + quiet;
    const th = showText ? fontSize + 4 : 0;
    const label = showText ? `<text x="${total / 2}" y="${height + fontSize + 1}" text-anchor="middle" font-family="monospace" font-size="${fontSize}">${String(text).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</text>` : '';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${height + th}" width="${total}" height="${height + th}" class="barcode"><rect width="100%" height="100%" fill="#fff"/><g fill="#000">${bars}</g>${label}</svg>`;
  }

  root.Barcode = { encode, svg };
}(typeof window !== 'undefined' ? window : globalThis));
