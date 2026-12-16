export function imageSrc(value: string | null | undefined, fallback: string) {
  if (!value) return fallback;
  if (/^(data:|https?:\/\/)/i.test(value)) return value;
  return `https://${value}`;
}
