/** Test helpers: re-export the shared virtual optical bench (js/sim.js). */
export {
  makeCamera, slopeToPixel, pixelToSlope, dotGrid, slopeOfTargetPoint, dotPixels,
  renderDotTarget as render, renderSiemensStar, defocusCovariancePx, blurAnisotropic,
  gaussianBlur, mulberry32, gaussian, finish,
} from '../js/sim.js';
