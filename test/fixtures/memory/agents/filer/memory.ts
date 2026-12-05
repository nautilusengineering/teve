import { defineMemory } from "teve/memory";
import { fileMemory, inMemory } from "teve/memory/file";
import { byPrincipal } from "teve/memory/scope";

export default defineMemory({ scope: byPrincipal, provider: fileMemory({ backend: inMemory() }) });
