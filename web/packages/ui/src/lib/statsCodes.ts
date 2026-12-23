// The session stats as four QR codes, for a machine that lets nothing out but a picture. Each code reads
// `UAM1:<n>/4:<part>:`; the parts together are the lines of Copy, deflated and written in Base45 (RFC 9285), the
// alphabet that a QR code packs best and that a phone's camera hands on as plain text.

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
const CODES = 4;

export function base45(bytes: Uint8Array) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 2) {
    const pair = i + 1 < bytes.length;
    let n = pair ? bytes[i] * 256 + bytes[i + 1] : bytes[i];
    for (let digit = 0; digit < (pair ? 3 : 2); digit++, n = Math.floor(n / 45)) out += ALPHABET[n % 45];
  }
  return out;
}

export async function statsCodes(lines: string): Promise<string[]> {
  const packed = new Blob([lines]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const text = base45(new Uint8Array(await new Response(packed).arrayBuffer()));
  const size = Math.ceil(text.length / CODES);
  // The colon at the end: a reader may cut a space there, which Base45 uses as a digit.
  return Array.from({ length: CODES }, (_, i) => `UAM1:${i + 1}/${CODES}:${text.slice(i * size, (i + 1) * size)}:`);
}
