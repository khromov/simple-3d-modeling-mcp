// No fonts are bundled: clients may block them, and the page would be larger. app.css falls back to those of the system.
import "../app.css";
import { mount } from "svelte";
import InlineView from "./InlineView.svelte";

mount(InlineView, { target: document.body });
