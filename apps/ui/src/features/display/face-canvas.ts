import type { FaceNumbers } from "@tavi/contracts/face";

/**
 * The sixteen numbers of the reference face (`face.ts`), drawn on a canvas: two eyes whose size, roundness, lids and
 * gaze follow the numbers, a brow over each, and a mouth that curves and opens. The whole face tilts and squashes with
 * them, and its brightness follows the energy. Nothing here decides what the face does: `faceStep` does.
 */
export function drawFace(context: CanvasRenderingContext2D, face: FaceNumbers, width: number, height: number, ink: string): void {
  context.clearRect(0, 0, width, height);
  const unit = Math.min(width, height);
  context.save();
  context.translate(width / 2, height / 2);
  context.rotate((face.tilt / 100) * (Math.PI / 18));
  context.scale(1 + face.squash / 400, 1 - face.squash / 400);
  context.globalAlpha = 0.55 + (face.energy / 100) * 0.45;
  context.fillStyle = ink;
  context.strokeStyle = ink;
  context.lineCap = "round";

  const gazeX = (face.gazeX / 100) * unit * 0.06;
  const gazeY = (-face.gazeY / 100) * unit * 0.05;
  const eyeWidth = unit * (0.08 + (face.eyeWidth / 100) * 0.12);
  const eyeHeight = unit * (0.06 + (face.eyeHeight / 100) * 0.2) * (face.eyeOpen / 100);
  const eyeY = -unit * 0.08 + gazeY;
  for (const side of [-1, 1] as const) {
    const x = side * unit * 0.2 + gazeX;
    // The lid slopes toward the face's middle for a frown, away for sadness: its two corners, side by side.
    const slope = (face.lidSlope / 100) * eyeHeight * 0.5 * side;
    const raise = (face.lidRaise / 100) * eyeHeight * 0.3;
    context.save();
    context.beginPath();
    context.moveTo(x - eyeWidth, eyeY - eyeHeight / 2 - raise - slope);
    context.lineTo(x + eyeWidth, eyeY - eyeHeight / 2 - raise + slope);
    context.lineTo(x + eyeWidth, eyeY + eyeHeight * 2);
    context.lineTo(x - eyeWidth, eyeY + eyeHeight * 2);
    context.closePath();
    context.clip();
    roundedRect(
      context,
      x - eyeWidth / 2,
      eyeY - eyeHeight / 2,
      eyeWidth,
      Math.max(1, eyeHeight),
      (face.eyeRound / 100) * Math.min(eyeWidth, eyeHeight) * 0.5,
    );
    context.fill();
    context.restore();

    const browY = eyeY - unit * (0.12 + (face.browHeight / 100) * 0.05) - eyeHeight * 0.3;
    const browTilt = (face.browAngle / 100) * unit * 0.03 * side;
    context.lineWidth = unit * 0.018;
    context.beginPath();
    context.moveTo(x - eyeWidth * 0.6, browY + browTilt);
    context.lineTo(x + eyeWidth * 0.6, browY - browTilt);
    context.stroke();
  }

  const mouthY = unit * 0.2;
  const mouthHalf = unit * (0.04 + (face.mouthWidth / 100) * 0.16);
  const curve = (face.mouthCurve / 100) * unit * 0.08;
  const open = (face.mouthOpen / 100) * unit * 0.1;
  context.lineWidth = unit * 0.02;
  context.beginPath();
  context.moveTo(-mouthHalf + gazeX * 0.3, mouthY - curve * 0.5);
  context.quadraticCurveTo(gazeX * 0.3, mouthY + curve + open, mouthHalf + gazeX * 0.3, mouthY - curve * 0.5);
  if (open > 1) {
    context.quadraticCurveTo(gazeX * 0.3, mouthY + curve - open * 0.2, -mouthHalf + gazeX * 0.3, mouthY - curve * 0.5);
    context.fill();
  } else context.stroke();
  context.restore();
}

function roundedRect(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}
