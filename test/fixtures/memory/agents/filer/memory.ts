import { defineMemory } from "@nautilusengineering/teve/memory";
import { fileMemory, inMemory } from "@nautilusengineering/teve/memory/file";
import { byPrincipal } from "@nautilusengineering/teve/memory/scope";

export default defineMemory({ scope: byPrincipal, provider: fileMemory({ backend: inMemory() }) });
