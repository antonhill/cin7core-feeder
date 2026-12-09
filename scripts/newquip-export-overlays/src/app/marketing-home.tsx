// Overlay: a dedicated NewQuip deployment has no Toolbox marketing page. Signed-out visitors are sent to sign-in.
import { redirect } from "next/navigation";

export default function MarketingHome(): never {
  redirect("/login");
}
