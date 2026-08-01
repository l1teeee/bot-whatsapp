const E164_REGEX = /^\+?[1-9]\d{7,14}$/;

export function isValidPhoneNumber(phoneNumber: string): boolean {
  return E164_REGEX.test(phoneNumber.trim());
}

export function normalizePhoneNumber(phoneNumber: string): string {
  const digitsOnly = phoneNumber.trim().replace(/[^\d+]/g, '');
  return digitsOnly.startsWith('+') ? digitsOnly : `+${digitsOnly}`;
}
