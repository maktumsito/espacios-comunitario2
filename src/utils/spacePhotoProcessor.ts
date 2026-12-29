const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_INPUT_BYTES = 10 * 1024 * 1024; // 10 MB
const TARGET_WIDTH = 640;
const TARGET_HEIGHT = 360;
export const MAX_SPACE_PHOTO_DATA_URL_LENGTH = 48_000;
const TARGET_DATA_URL_LENGTH = 36_000;

export const SPACE_PHOTO_POSITIONS = [
  { label: 'Superior', value: '50% 22%' },
  { label: 'Centro', value: '50% 50%' },
  { label: 'Inferior', value: '50% 78%' },
] as const;

export function isSafeSpacePhotoUrl(url?: string): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > MAX_SPACE_PHOTO_DATA_URL_LENGTH) return false;
  if (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) return true;
  if (/^\/assets\/[A-Za-z0-9/_.-]+\.(jpg|jpeg|png|webp)$/i.test(trimmed)) return true;
  return false;
}

export function isSafeObjectPosition(pos?: string): boolean {
  if (!pos || typeof pos !== 'string') return false;
  return /^\d{1,3}%\s+\d{1,3}%$/.test(pos.trim());
}

/**
 * Validates, center-crops (16:9), resizes, and compresses a user-selected space
 * photograph using an offscreen canvas so metadata/EXIF are stripped and the
 * resulting JPEG Data URL remains compact for Firestore synchronization.
 */
export async function processSpacePhotoFile(file: File): Promise<string> {
  if (!file) {
    throw new Error('No se seleccionó ningún archivo de imagen.');
  }
  if (!ALLOWED_MIME_TYPES.has(file.type)) {
    throw new Error('Formato no compatible. Usa una imagen JPG, PNG o WebP.');
  }
  if (file.size > MAX_INPUT_BYTES) {
    throw new Error('La imagen supera el límite de 10 MB. Selecciona un archivo más liviano.');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('No se pudo leer la imagen seleccionada.'));
      el.src = objectUrl;
    });

    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (!srcW || !srcH) {
      throw new Error('La imagen seleccionada no tiene dimensiones válidas.');
    }

    const canvas = document.createElement('canvas');
    canvas.width = TARGET_WIDTH;
    canvas.height = TARGET_HEIGHT;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Tu navegador no permite procesar imágenes en este momento.');
    }

    // Center-crop source to 16:9 target aspect ratio without distortion
    const targetAspect = TARGET_WIDTH / TARGET_HEIGHT;
    const srcAspect = srcW / srcH;
    let sx = 0;
    let sy = 0;
    let sw = srcW;
    let sh = srcH;
    if (srcAspect > targetAspect) {
      sw = Math.round(srcH * targetAspect);
      sx = Math.round((srcW - sw) / 2);
    } else if (srcAspect < targetAspect) {
      sh = Math.round(srcW / targetAspect);
      sy = Math.round((srcH - sh) / 2);
    }

    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, TARGET_WIDTH, TARGET_HEIGHT);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, TARGET_WIDTH, TARGET_HEIGHT);

    const qualities = [0.78, 0.68, 0.58, 0.48, 0.4];
    let bestDataUrl = '';
    for (const quality of qualities) {
      const candidate = canvas.toDataURL('image/jpeg', quality);
      bestDataUrl = candidate;
      if (candidate.length <= TARGET_DATA_URL_LENGTH) {
        return candidate;
      }
    }

    // Fallback smaller resolution if image is extremely noisy/detailed
    canvas.width = 480;
    canvas.height = 270;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, 480, 270);
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 480, 270);
    const compact = canvas.toDataURL('image/jpeg', 0.55);
    if (compact.length <= MAX_SPACE_PHOTO_DATA_URL_LENGTH) {
      return compact;
    }

    if (bestDataUrl.length <= MAX_SPACE_PHOTO_DATA_URL_LENGTH) {
      return bestDataUrl;
    }

    throw new Error('No fue posible comprimir la imagen lo suficiente. Intenta con otra fotografía.');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
