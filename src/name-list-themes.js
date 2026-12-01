// The themed lists shipped in the Name Lists library, alongside each
// platform's default list. Theme names skip the slot-initial convention the
// default lists follow. Shipped names are unique across every built-in list
// and the default persona library (see test/name-lists.test.js). Titles of
// franchises are starred out on purpose.
export const platformLabels = {
  codex: "Codex",
  claude: "Claude Code",
  antigravity: "Antigravity",
  opencode: "OpenCode v1",
  opencode2: "OpenCode v2",
  cursor_cli: "Cursor CLI",
  cursor_ide: "Cursor IDE",
  grok: "Grok Build",
  copilot: "GitHub Copilot CLI",
  vibe: "Mistral Vibe",
  claude_desktop: "Claude Desktop",
  general: "General",
};

export const nameListThemes = [
  { id: "star-trek", title: "St*r Tr*k", names: ["Kirk", "Spock", "Riker", "Data", "McCoy", "Sisko", "Picard", "Worf", "Uhura", "Janeway", "Scotty", "Sulu"] },
  { id: "philosophers", title: "Philosophers", names: ["Socrates", "Plato", "Aristotle", "Descartes", "Confucius", "Kant", "Hume", "Spinoza", "Hegel", "Nietzsche", "Locke", "Kierkegaard"] },
  { id: "star-wars", title: "St*r W*rs", names: ["Luke", "Leia", "Han", "Yoda", "Obi-Wan", "Chewbacca", "Lando", "Rey", "Ahsoka", "Anakin", "Padme", "Finn"] },
  { id: "lord-of-the-rings", title: "The L*rd of the R*ngs", names: ["Gandalf", "Frodo", "Samwise", "Aragorn", "Legolas", "Gimli", "Boromir", "Merry", "Pippin", "Galadriel", "Arwen", "Bilbo"] },
  { id: "scientists", title: "Scientists", names: ["Newton", "Galileo", "Kepler", "Darwin", "Curie", "Faraday", "Tesla", "Einstein", "Franklin", "Feynman", "Bohr", "Pasteur"] },
  { id: "computer-pioneers", title: "Computer Pioneers", names: ["Lovelace", "Babbage", "Turing", "Hopper", "Shannon", "Dijkstra", "Ritchie", "McCarthy", "Backus", "Engelbart", "Knuth", "Hamilton"] },
  { id: "mathematicians", title: "Mathematicians", names: ["Euclid", "Pythagoras", "Archimedes", "Fibonacci", "Fermat", "Euler", "Gauss", "Riemann", "Noether", "Ramanujan", "Hilbert", "Cantor"] },
  { id: "greek-gods", title: "Greek Gods", names: ["Zeus", "Hera", "Athena", "Apollo", "Artemis", "Hermes", "Poseidon", "Ares", "Aphrodite", "Hephaestus", "Demeter", "Dionysus"] },
  { id: "norse-gods", title: "Norse Gods", names: ["Odin", "Thor", "Loki", "Frigg", "Baldur", "Tyr", "Heimdall", "Freyr", "Sif", "Bragi", "Idun", "Njord"] },
  { id: "arthurian-legend", title: "Arthurian Legend", names: ["Merlin", "Lancelot", "Guinevere", "Gawain", "Percival", "Galahad", "Tristan", "Morgana", "Bedivere", "Nimue", "Mordred", "Isolde"] },
  { id: "shakespeare", title: "Shakespeare", names: ["Hamlet", "Ophelia", "Macbeth", "Othello", "Romeo", "Portia", "Prospero", "Puck", "Falstaff", "Rosalind", "Viola", "Iago"] },
  { id: "composers", title: "Composers", names: ["Bach", "Mozart", "Beethoven", "Chopin", "Vivaldi", "Handel", "Haydn", "Brahms", "Debussy", "Tchaikovsky", "Verdi", "Schubert"] },
  { id: "great-painters", title: "Great Painters", names: ["Leonardo", "Michelangelo", "Rembrandt", "Vermeer", "Monet", "Van-Gogh", "Picasso", "Kahlo", "Dali", "O'Keeffe", "Matisse", "Cezanne"] },
  { id: "explorers", title: "Explorers", names: ["Magellan", "Shackleton", "Amundsen", "Earhart", "Tenzing", "Armstrong", "Gagarin", "Cousteau", "Livingstone", "Bly", "Hillary", "Polo"] },
  { id: "stars", title: "Stars", names: ["Vega", "Rigel", "Altair", "Deneb", "Polaris", "Antares", "Betelgeuse", "Arcturus", "Capella", "Spica", "Aldebaran", "Procyon"] },
  { id: "dune", title: "D*ne", names: ["Paul", "Jessica", "Leto", "Chani", "Stilgar", "Duncan", "Gurney", "Alia", "Thufir", "Irulan", "Liet", "Feyd"] },
  { id: "harry-potter", title: "H*rry P*tter", names: ["Harry", "Hermione", "Ron", "Dumbledore", "Hagrid", "Snape", "Luna", "Neville", "Sirius", "McGonagall", "Ginny", "Draco"] },
  { id: "fictional-detectives", title: "Fictional Detectives", names: ["Sherlock", "Poirot", "Columbo", "Marple", "Maigret", "Marlowe", "Dupin", "Spade", "Morse", "Drew", "Monk", "Wimsey"] },
  { id: "dan-da-dan", title: "D*n Da D*n", names: ["Momo", "Okarun", "Aira", "Jiji", "Vamola", "Turbo-Granny", "Seiko", "Kinta", "Rin", "Silky", "Zuma", "Evil-Eye"] },
  { id: "kpop-demon-hunters", title: "KP*p D*mon Hunters", names: ["Rumi", "Mira", "Zoey", "Celine", "Bobby", "Jinu", "Abby", "Mystery", "Romance", "Derpy", "Baby", "Gwi-Ma"] },
  { id: "toy-story", title: "T*y St*ry", names: ["Woody", "Buzz", "Jessie", "Rex", "Hamm", "Slinky", "Bo-Peep", "Bullseye", "Forky", "Zurg", "Lotso", "Wheezy"] },
  { id: "muppets", title: "The M*ppets", names: ["Kermit", "Piggy", "Fozzie", "Gonzo", "Animal", "Rowlf", "Scooter", "Beaker", "Statler", "Waldorf", "Bunsen", "Rizzo"] },
  { id: "witcher", title: "The W*tcher", names: ["Geralt", "Yennefer", "Dandelion", "Ciri", "Triss", "Vesemir", "Eskel", "Lambert", "Zoltan", "Regis", "Roach", "Emhyr"] },
];
