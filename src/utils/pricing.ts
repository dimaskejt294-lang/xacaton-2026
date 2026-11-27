export interface TariffPricingInput {
  title: string;
  price: number;
  lessons_count: number;
}

export interface CheckoutPricingSummary {
  childrenCount: number;
  baseUnitPrice: number;
  discountPerChild: number;
  discountedUnitPrice: number;
  baseTotalPrice: number;
  totalDiscount: number;
  finalTotalPrice: number;
  totalLessons: number;
  hasMultiChildDiscount: boolean;
}

export const MULTI_CHILD_SINGLE_DISCOUNT_RUB = 200;
export const MULTI_CHILD_SUB4_DISCOUNT_RUB = 1000;

export function isSingleVisitDiscountEligibleTariff(tariffTitle: string): boolean {
  return /пробн|разов/i.test(tariffTitle);
}

export function isSubscription4DiscountEligibleTariff(
  tariff: Pick<TariffPricingInput, 'title' | 'lessons_count'>
): boolean {
  return tariff.lessons_count === 4 || /абонемент.*4|4\s*занят/i.test(tariff.title);
}

export function getMultiChildDiscountPerChild(tariff: TariffPricingInput): number {
  if (isSingleVisitDiscountEligibleTariff(tariff.title)) {
    return MULTI_CHILD_SINGLE_DISCOUNT_RUB;
  }
  if (isSubscription4DiscountEligibleTariff(tariff)) {
    return MULTI_CHILD_SUB4_DISCOUNT_RUB;
  }
  return 0;
}

export function calculateCheckoutPricing(
  tariff: TariffPricingInput,
  rawChildrenCount: number
): CheckoutPricingSummary {
  const childrenCount = Math.max(1, Math.floor(rawChildrenCount));
  const rawDiscount = childrenCount >= 2 ? getMultiChildDiscountPerChild(tariff) : 0;
  const discountedUnitPrice = Math.max(0, tariff.price - rawDiscount);
  const effectiveDiscountPerChild = Math.max(0, tariff.price - discountedUnitPrice);
  const baseTotalPrice = tariff.price * childrenCount;
  const totalDiscount = effectiveDiscountPerChild * childrenCount;
  const finalTotalPrice = discountedUnitPrice * childrenCount;

  return {
    childrenCount,
    baseUnitPrice: tariff.price,
    discountPerChild: effectiveDiscountPerChild,
    discountedUnitPrice,
    baseTotalPrice,
    totalDiscount,
    finalTotalPrice,
    totalLessons: tariff.lessons_count * childrenCount,
    hasMultiChildDiscount: totalDiscount > 0,
  };
}
