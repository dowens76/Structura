import { redirect } from "next/navigation";

// Translations are managed on the Manage Content page now.
export default function TranslationsPage() {
  redirect("/content");
}
