// Small animated GIF writer (GIF89a, one 256-colour palette for all frames).
function createGif(width, height, palette) {
  const out = [];
  const byte = v => out.push(v & 255);
  const short = v => { byte(v); byte(v >> 8); };
  const text = s => { for (const c of s) byte(c.charCodeAt(0)); };

  text('GIF89a'); short(width); short(height); byte(0xf7); byte(0); byte(0);
  for (let i = 0; i < 256; i++) { const c = palette[i] || [0, 0, 0]; byte(c[0]); byte(c[1]); byte(c[2]); }
  byte(0x21); byte(0xff); byte(11); text('NETSCAPE2.0'); byte(3); byte(1); short(0); byte(0); // loop forever

  // LZW compression of one frame of palette indexes
  function compress(pixels) {
    const CLEAR = 256, END = 257;
    let size = 9, next = 258, bits = 0, count = 0, block = [];
    const dict = new Map();
    const flush = () => { byte(block.length); for (const b of block) byte(b); block = []; };
    const emit = code => {
      bits |= code << count; count += size;
      while (count >= 8) { block.push(bits & 255); bits >>>= 8; count -= 8; if (block.length === 255) flush(); }
    };
    byte(8); emit(CLEAR);
    let prefix = pixels[0];
    for (let i = 1; i < pixels.length; i++) {
      const k = pixels[i], key = (prefix << 8) | k, found = dict.get(key);
      if (found !== undefined) { prefix = found; continue; }
      emit(prefix);
      if (next === 4096) { emit(CLEAR); dict.clear(); next = 258; size = 9; }
      else { if (next >= (1 << size)) size++; dict.set(key, next++); }
      prefix = k;
    }
    emit(prefix); emit(END);
    if (count > 0) block.push(bits & 255);
    if (block.length) flush();
    byte(0);
  }

  return {
    addFrame(indexes, delayMs) {
      byte(0x21); byte(0xf9); byte(4); byte(0); short(Math.round(delayMs / 10)); byte(0); byte(0);
      byte(0x2c); short(0); short(0); short(width); short(height); byte(0);
      compress(indexes);
    },
    finish() { byte(0x3b); return new Blob([new Uint8Array(out)], { type: 'image/gif' }); }
  };
}
