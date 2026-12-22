export function inviteCode(text: string): string | null {
  // Our five localized share messages all put the code after the last colon.
  const candidate = text.split(/[:：]/).pop()!.trim().toUpperCase().replace(/[\s-]/g, '');
  return /^[A-Z0-9]{6}$/.test(candidate) ? candidate : null;
}
