import { BRAND_LOGO_URL, BRAND_NAME } from "@rozenblum/shared";

export default function BrandLogo({ className }: { className?: string }) {
  return <img src={BRAND_LOGO_URL} alt={BRAND_NAME} width={192} height={192} className={className} />;
}
