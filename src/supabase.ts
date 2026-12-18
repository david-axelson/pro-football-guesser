import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

// The Supabase project is shared with another app, so every game object lives in the `pfg` schema.
export const supabase =
  url && anonKey
    ? createClient(url, anonKey, { db: { schema: "pfg" } })
    : null;
