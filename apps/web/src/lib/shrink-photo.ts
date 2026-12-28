/** Long enough to show a stain, small enough for a stairwell with one bar of signal. */
const LONG_SIDE = 1280;

async function read(file: Blob): Promise<ImageBitmap | HTMLImageElement | null> {
  try {
    return await createImageBitmap(file);
  } catch {
    // an older phone, or a format that only its pictures can show
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * A photo made small on the phone that took it (OPS-8). Drawn again, it also loses what a camera
 * writes into its files, such as the place it was taken at. Null when it cannot be read.
 */
export async function shrinkPhoto(file: Blob, longSide = LONG_SIDE): Promise<Blob | null> {
  const img = await read(file);
  if (!img) return null;
  const scale = Math.min(1, longSide / Math.max(img.width, img.height, 1));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const pen = canvas.getContext("2d");
  if (!pen) return null;
  // a JPEG has no see-through parts; without this they come out black
  pen.fillStyle = "#fff";
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.75));
}
