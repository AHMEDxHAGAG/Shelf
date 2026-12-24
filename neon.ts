import { defineConfig } from "@neon/config/v1";

// Declares Shelf's dedicated private PDF object storage bucket for Neon branches.
// Existing Neon Postgres and Neon Auth configuration remain managed independently.
export default defineConfig({
  buckets: {
    "shelf-private-pdfs": {},
  },
});
