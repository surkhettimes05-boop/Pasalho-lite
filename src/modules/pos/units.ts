// Loose goods are entered manually. Device barcode formats require store calibration.
export function allowsFraction(unit: string) {
  return /^(kg|kilogram[s]?|g|gram[s]?|lit(er|re)s?|l|ml|m|met(er|re)s?)$/i.test(
    unit.trim(),
  );
}
