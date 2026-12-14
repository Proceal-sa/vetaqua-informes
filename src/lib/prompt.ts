import type { FirestoreInforme } from '../types';

export const ADMIN_PROMPT_INSTRUCTION =
  'Redacta los siguientes hallazgos de necropsia en español como un médico veterinario especialista en ictiopatología. Tono ejecutivo, técnico, sobrio y directo. Prohibido usar emojis, listas decorativas, saludos o frases que parezcan generadas por IA. Mantén la numeración exacta de cada hallazgo para vincularlo con sus fotografías:';

export function buildAdminCopyPayload(informe: FirestoreInforme): string {
  const metadataLines: string[] = [
    `Empresa / Piscícola: ${informe.empresa || 'No especificada'}`,
    `Médico Veterinario: ${informe.veterinario || 'No especificado'}`,
  ];
  if (informe.estanque) {
    metadataLines.push(`Estanque / Lote: ${informe.estanque}`);
  }
  if (informe.especie) {
    metadataLines.push(`Especie: ${informe.especie}`);
  }

  const findingsLines = informe.hallazgos.map((h, idx) => {
    const num = h.numero ?? idx + 1;
    const photoNote =
      h.cantidadFotos > 0
        ? ` [${h.cantidadFotos} ${h.cantidadFotos === 1 ? 'foto adjunta' : 'fotos adjuntas'}]`
        : '';
    return `${num}. ${h.texto}${photoNote}`;
  });

  return `${ADMIN_PROMPT_INSTRUCTION}\n\nDatos del caso:\n${metadataLines.join('\n')}\n\nHallazgos dictados:\n${findingsLines.join('\n')}`;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}
