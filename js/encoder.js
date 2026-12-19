// Background worker: turns a picture into PNG bytes without holding up painting.
onmessage = async ({ data: { id, img } }) => {
  try {
    const c = new OffscreenCanvas(img.width, img.height);
    c.getContext('2d').drawImage(img, 0, 0);
    img.close();
    const bytes = await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer();
    postMessage({ id, bytes }, [bytes]);
  } catch (e) { postMessage({ id, error: String(e) }); }
};
