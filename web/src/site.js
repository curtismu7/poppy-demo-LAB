import { AIRLINE } from "./brand/airlineBrand.js";
import { PROMPTS } from "./agentAsk.js";

const prompt = (id) => PROMPTS.find((p) => p.id === id).text;

// The site is content, never components: ConsumerViews and SiteHome provide every layout and interaction.
export default {
  story: {
    header: "Poppy, the personal agent, in conversation",
    lead: "Ask an agent about an airline trip and watch discovery, sign-in, a token and a signed call become a labelled run. Mock is simulated; Real follows your run. You always choose whether to sign in.",
  },
  nav: [
    { label: "Trip help", prompt: prompt("trips") },
    { label: "Your information", prompt: prompt("me") },
  ],
  hero: {
    title: AIRLINE.name,
    blurb: "Your personal agent can help you understand airline trips, bookings, flight status, seats, and the information this example Company holds about you.",
  },
  section: "Ask about an example account",
  cards: [
    { id: "trips", title: "Upcoming trips", sub: "Let your agent ask about an airline trip in this example run.", cta: "Ask about my trips", prompt: prompt("trips") },
    { id: "bookings", title: "Your bookings", sub: "Ask the example Company to show your airline bookings.", cta: "Show my bookings", prompt: prompt("bookings") },
    { id: "me", title: "Your account", sub: "See how your agent asks what this example Company knows about you.", cta: "Ask about my account", prompt: prompt("me") },
  ],
  trips: { title: "Prefer a bigger conversation?", blurb: "Expand the assistant from its corner to a page of its own.", cta: "Ask about my trips", prompt: prompt("trips") },
  assistant: "Personal agent",
  fine: "This airline, its trips, bookings and account details are made up for this lab. The agent demonstrates the Personal Agent Protocol; it does not book flights or reach a real airline.",
};
