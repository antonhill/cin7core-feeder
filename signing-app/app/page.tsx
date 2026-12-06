import { notFound } from "next/navigation";

// Nothing lives at the root of the signing origin.
export default function Home() {
  notFound();
}
