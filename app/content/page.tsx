import ManageContent from "@/components/content/ManageContent";

export const metadata = { title: "Manage Content — Structura" };
export const dynamic = "force-dynamic";

export default async function ContentPage({
  searchParams,
}: {
  searchParams: Promise<{ install?: string }>;
}) {
  const { install } = await searchParams;
  return <ManageContent highlight={install} />;
}
