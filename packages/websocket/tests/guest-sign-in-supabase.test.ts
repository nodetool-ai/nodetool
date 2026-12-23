import { describeGuestSignIn } from "./guest-sign-in-scenario.js";

describeGuestSignIn("supabase", {
  SUPABASE_URL: "https://project.supabase.example.com",
  SUPABASE_KEY: "service-role-key-for-tests",
  SUPABASE_ANON_KEY: "anon-key-for-tests"
});
