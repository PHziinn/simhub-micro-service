import { parsePhoneNumberFromString } from "libphonenumber-js/max";

export function normalizeWhatsapp(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 80) return null;
  let input = value.trim();
  if (!/^\+?[\d\s().-]+$/.test(input)) return null;
  if (input.startsWith("00")) input = "+" + input.slice(2);
  const digits = input.replace(/\D/g, "");
  if (!input.startsWith("+") && /^55\d{10,11}$/.test(digits))
    input = "+" + digits;
  const phone = parsePhoneNumberFromString(input, {
    defaultCountry: "BR",
    extract: false,
  });
  return phone?.isValid() && !phone.ext ? phone.number : null;
}
