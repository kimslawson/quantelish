// Background worker: turns a picture into PNG bytes, or squeezes the bytes it's given, without
// holding up painting.
onmessage = async ({ data: { id, img, raw } }) => {
  try {
    if (raw) {
      const bytes = await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer();
      postMessage({ id, bytes }, [bytes]);
      return;
    }
    const c = new OffscreenCanvas(img.width, img.height);
    c.getContext('2d').drawImage(img, 0, 0);
    img.close();
    const bytes = await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer();
    postMessage({ id, bytes }, [bytes]);
  } catch (e) { postMessage({ id, error: String(e) }); }
};
