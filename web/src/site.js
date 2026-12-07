import { AIRLINE } from "./brand/airlineBrand.js";
import { PROMPTS } from "./agentAsk.js";

const prompt = (id) => PROMPTS.find((p) => p.id === id).text;

// The site is content, never components: ConsumerViews and SiteHome provide every layout and interaction.
export default {
  story: {
    header: "Poppy, the personal agent, in conversation",
    lead: "Ask an agent about an order and watch discovery, sign-in, a token and a signed call become a labelled run. Mock is simulated; Real follows your run. You always choose whether to sign in.",
  },
  nav: [
    { label: "Order help", prompt: prompt("order") },
    { label: "Your information", prompt: prompt("me") },
  ],
  hero: {
    title: AIRLINE.name,
    blurb: "Your personal agent can help you understand an order, its stock, and the information this example Company holds about you.",
  },
  section: "Ask about an example account",
  cards: [
    { id: "order", title: "Track an order", sub: "Let your agent ask about the order in this example run.", cta: "Ask about my order", prompt: prompt("order") },
    { id: "stock", title: "Check stock", sub: "Ask whether the example Company has your size in stock.", cta: "Ask about stock", prompt: prompt("stock") },
    { id: "me", title: "Your account", sub: "See how your agent asks what this example Company knows about you.", cta: "Ask about my account", prompt: prompt("me") },
  ],
  trips: { title: "Prefer a bigger conversation?", blurb: "Expand the assistant from its corner to a page of its own.", cta: "Ask about my order", prompt: prompt("order") },
  assistant: "Personal agent",
  fine: "This airline, its order and account details are made up for this lab. The agent demonstrates the Personal Agent Protocol; it does not book flights or reach a real airline.",
};
