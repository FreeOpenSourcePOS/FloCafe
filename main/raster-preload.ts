export {};
const { contextBridge, ipcRenderer } = require('electron');
let readySent = false;
// Tells the main process the preload ran, so a surface that never gets ready can be diagnosed.
ipcRenderer.send('flo:raster-preload');

/** The raster surface exposes only request delivery and result submission. */
contextBridge.exposeInMainWorld('__floRaster', {
  onRequest: (callback: (request: unknown) => void) => {
    const handler = (_event: unknown, request: unknown) => callback(request);
    ipcRenderer.on('flo:raster-request', handler);
    if (!readySent) {
      readySent = true;
      ipcRenderer.send('flo:raster-ready');
    }
    return () => ipcRenderer.removeListener('flo:raster-request', handler);
  },
  sendResult: (result: unknown) => ipcRenderer.send('flo:raster-result', result),
});
