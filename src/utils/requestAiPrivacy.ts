type PersonalFields = Partial<Record<'responsable' | 'rut' | 'telefonoContacto' | 'emailContacto' | 'domicilio', string>>;

/** Called in the browser before networking; the applicant directory never leaves it. */
export function redactRequestPersonalData(text: string, detected: PersonalFields = {}): string {
  let redacted = text.normalize('NFC');
  const values = (['responsable', 'rut', 'telefonoContacto', 'emailContacto', 'domicilio'] as const).map(key => detected[key]);
  for (const value of values.filter((v): v is string => !!v?.trim()).sort((a, b) => b.length - a.length)) {
    const escaped = value.trim().normalize('NFC').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    redacted = redacted.replace(new RegExp(escaped, 'gi'), '[DATO PERSONAL]');
  }
  if (detected.rut) {
    const compactRut = detected.rut.replace(/[^\dk]/gi, '');
    if (compactRut.length >= 8) redacted = redacted.replace(new RegExp(`(?<![\\dk])${compactRut.split('').join('[\\s.-]*')}(?![\\dk])`, 'gi'), '[RUT]');
  }
  return redacted
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[CORREO]')
    .replace(/\b\d{1,2}\.?\d{3}\.?\d{3}\s*-\s*[\dk]\b/gi, '[RUT]')
    .replace(/\b(?:rut|run)\s*[:=#-]?\s*\d{7,8}[\dk]?\b/gi, '[RUT]')
    .replace(/(?<!\d)(?:\+?56[ .-]*)?(?:9(?:[ .-]*\d){8}|2(?:[ .-]*\d){8}|[3-7]\d(?:[ .-]*\d){7})(?!\d)/g, '[TELÉFONO]')
    .replace(/\b(?:av\.?|avenida|calle|pasaje|pje\.?|camino|parcela|condominio|villa|poblaci[oó]n)\s+[a-z0-9áéíóúüñ.\s-]{2,60}(?:n[°º]?\s*\d+|\d{1,5})(?:\s*(?:depto|departamento|casa|block|torre|oficina)\.?\s*[a-z0-9-]+)?/gi, '[DIRECCIÓN]')
    .replace(/\b(?:cumplea[ñn]os\s+de|festejad[oa]\s*[:=-]?|ni[ñn][oa]\s*[:=-]?|menor\s*[:=-]?|hij[oa]\s*[:=-]?)\s*(?!el\b|la\b|los\b|las\b|un\b|una\b|para\b|en\b)[a-záéíóúüñ]{2,}(?:\s+(?!el\b|la\b|los\b|las\b|de\b|del\b|para\b|con\b|en\b|y\b)[a-záéíóúüñ]{2,}){0,2}/gi, '[MENOR]')
    .replace(/\b\d{1,2}\s+a[ñn]os\b/gi, '[EDAD]')
    .replace(/\b(?:rut|tel[eé]fono|tel|fono|celular|correo|email|domicilio|direcci[oó]n|solicitante|responsable|nombre|apoderado|tutor)\s*[:=]\s*[^,;\n]+?(?=\s+(?:solicita|necesita|requiere|para)\b|[,;\n]|$)/gi, '[DATO PERSONAL]');
}
