import { getSpaceColor, normalizeSpaceName } from './spacesData';
import { isSafeObjectPosition, isSafeSpacePhotoUrl } from '../utils/spacePhotoProcessor';
import auditorioImg from '../assets/images/space_auditorio_1798565273724.jpg';
import gimnasioImg from '../assets/images/space_gimnasio_deportes_1798565274591.jpg';
import espejosImg from '../assets/images/space_espejos_danza_1798565273789.jpg';
import salasImg from '../assets/images/space_sala_clases_1798565276604.jpg';
import cocinaPatioImg from '../assets/images/space_cocina_patio_1798565275903.jpg';

export const LOGIN_ATRIUM_IMAGE = '/assets/aistudio/image_7e4634ec.png';

const IMG_AUDITORIO = auditorioImg;
const IMG_GIMNASIO = gimnasioImg;
const IMG_ESPEJOS = espejosImg;
const IMG_SALAS = salasImg;
const IMG_COCINA_PATIO = cocinaPatioImg;

export interface SpaceVisualAsset {
  src: string;
  alt: string;
  objectPosition: string;
  accentColor: string;
}

const SPACE_IMAGE_MAP: Record<string, { src: string; alt: string; objectPosition: string }> = {
  AUDITORIO: {
    src: IMG_AUDITORIO,
    alt: 'Vista arquitectónica del Auditorio principal con escenario de madera y graderías',
    objectPosition: '50% 52%',
  },
  GIMNASIO: {
    src: IMG_GIMNASIO,
    alt: 'Vista interior del Gimnasio multiuso con iluminación natural y cancha deportiva',
    objectPosition: '50% 55%',
  },
  MULTICANCHA: {
    src: IMG_GIMNASIO,
    alt: 'Vista de la Multicancha comunitaria para deportes y recreación',
    objectPosition: '50% 72%',
  },
  'SALA DE ESPEJOS': {
    src: IMG_ESPEJOS,
    alt: 'Sala de Espejos luminosa con piso flotante de madera para danza y ensayos',
    objectPosition: '50% 50%',
  },
  TATAMI: {
    src: IMG_ESPEJOS,
    alt: 'Espacio Tatami para disciplinas corporales, yoga y artes marciales',
    objectPosition: '30% 68%',
  },
  'SALA 2': {
    src: IMG_SALAS,
    alt: 'Sala 2 comunitaria equipada para talleres y actividades grupales',
    objectPosition: '28% 58%',
  },
  'SALA 3': {
    src: IMG_SALAS,
    alt: 'Sala 3 multiuso para encuentros culturales y clubes comunitarios',
    objectPosition: '50% 50%',
  },
  'SALA 4': {
    src: IMG_SALAS,
    alt: 'Sala 4 luminosa para talleres infantiles y estimulación temprana',
    objectPosition: '36% 42%',
  },
  'SALA 5': {
    src: IMG_SALAS,
    alt: 'Sala 5 para apoyo escolar, idiomas y talleres formativos',
    objectPosition: '62% 55%',
  },
  'SALA 6': {
    src: IMG_SALAS,
    alt: 'Sala 6 comunitaria amplia para reuniones vecinales y actividades grupales',
    objectPosition: '45% 38%',
  },
  BIBLIOTECA: {
    src: IMG_SALAS,
    alt: 'Biblioteca comunitaria con estanterías de madera y zona de lectura natural',
    objectPosition: '82% 58%',
  },
  'BOX 1': {
    src: IMG_SALAS,
    alt: 'Box 1 de atención personalizada y apoyo individual',
    objectPosition: '55% 48%',
  },
  COCINA: {
    src: IMG_COCINA_PATIO,
    alt: 'Cocina comunitaria equipada con mesón central para talleres gastronómicos',
    objectPosition: '26% 56%',
  },
  'PATIO EXTERIOR': {
    src: IMG_COCINA_PATIO,
    alt: 'Patio exterior comunitario luminoso para recreación y actividades al aire libre',
    objectPosition: '88% 52%',
  },
};

const CATEGORY_IMAGE_MAP: Record<string, { src: string; alt: string; objectPosition: string }> = {
  Eventos: {
    src: IMG_AUDITORIO,
    alt: 'Espacio comunitario para eventos y ceremonias',
    objectPosition: '50% 50%',
  },
  Deportes: {
    src: IMG_GIMNASIO,
    alt: 'Espacio comunitario deportivo con luz natural',
    objectPosition: '50% 55%',
  },
  'Salas de Clases': {
    src: IMG_SALAS,
    alt: 'Sala comunitaria para talleres y estudio',
    objectPosition: '50% 50%',
  },
  Especiales: {
    src: IMG_COCINA_PATIO,
    alt: 'Espacio comunitario especializado',
    objectPosition: '30% 55%',
  },
  Exterior: {
    src: IMG_COCINA_PATIO,
    alt: 'Espacio comunitario al aire libre',
    objectPosition: '85% 50%',
  },
};

export interface CustomSpacePhotoOverride {
  imageUrl?: string;
  imagePosition?: string;
}

/**
 * Resolves an architectural photograph and framing for any community space,
 * honoring a validated custom photo override when configured by an administrator,
 * and supporting composite space names (e.g. "SALA 2 + SALA 3") and custom spaces.
 */
export function getSpaceVisualAsset(
  spaceName?: string,
  category?: string,
  color?: string,
  customOverride?: CustomSpacePhotoOverride | null
): SpaceVisualAsset {
  const primaryPart = (spaceName || '').split(/[+,/]/)[0]?.trim();
  const normalized = primaryPart ? normalizeSpaceName(primaryPart) : '';
  const directMatch = normalized ? SPACE_IMAGE_MAP[normalized] : undefined;
  const categoryMatch = category ? CATEGORY_IMAGE_MAP[category] : undefined;
  const fallback = directMatch ?? categoryMatch ?? {
    src: LOGIN_ATRIUM_IMAGE,
    alt: spaceName ? `Vista del espacio ${spaceName}` : 'Centro Comunitario CCD Diaguitas',
    objectPosition: '50% 50%',
  };

  const hasCustomPhoto = Boolean(customOverride?.imageUrl && isSafeSpacePhotoUrl(customOverride.imageUrl));
  const resolved = hasCustomPhoto
    ? {
        src: customOverride!.imageUrl!.trim(),
        alt: spaceName ? `Fotografía del espacio ${spaceName}` : fallback.alt,
        objectPosition: isSafeObjectPosition(customOverride?.imagePosition)
          ? customOverride!.imagePosition!.trim()
          : '50% 50%',
      }
    : {
        ...fallback,
        objectPosition: isSafeObjectPosition(customOverride?.imagePosition)
          ? customOverride!.imagePosition!.trim()
          : fallback.objectPosition,
      };

  return {
    ...resolved,
    accentColor: color || (primaryPart ? getSpaceColor(normalized) : '#1d4ed8'),
  };
}
