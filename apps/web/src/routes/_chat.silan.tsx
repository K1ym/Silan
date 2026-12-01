import { createFileRoute, redirect } from "@tanstack/react-router";
import { validateSilanSearch } from "../components/silan/SilanConversation.logic";

export const Route = createFileRoute("/_chat/silan")({
  validateSearch: validateSilanSearch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/", search, replace: true });
  },
});
