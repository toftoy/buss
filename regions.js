// Areas with real-time bus positions in Entur (one codespace each). Shared by index.html (classic
// script) and Bussjakt (jakt/region.js imports it for this side effect). Ruter (RUT) sends no
// vehicle positions, so it is not here. centre = the main town, zoom = start zoom on the bus map.
globalThis.REGIONS = [
  { id: "SKY", name: "Skyss (Bergen/Vestland)", city: "Bergen", centre: [60.3920, 5.3240], zoom: 12 },
  { id: "ATB", name: "AtB (Trondheim/Trøndelag)", city: "Trondheim", centre: [63.4305, 10.3951], zoom: 12 },
  { id: "KOL", name: "Kolumbus (Stavanger/Rogaland)", city: "Stavanger", centre: [58.9700, 5.7331], zoom: 12 },
  { id: "AKT", name: "AKT (Kristiansand/Agder)", city: "Kristiansand", centre: [58.1467, 7.9956], zoom: 12 },
  { id: "BRA", name: "Brakar (Drammen/Buskerud)", city: "Drammen", centre: [59.7439, 10.2045], zoom: 12 },
  { id: "OST", name: "Østfold kollektivtrafikk (Fredrikstad)", city: "Fredrikstad", centre: [59.2181, 10.9298], zoom: 12 },
  { id: "MOR", name: "FRAM (Ålesund/Møre og Romsdal)", city: "Ålesund", centre: [62.4723, 6.1549], zoom: 12 },
  { id: "TRO", name: "Svipper (Tromsø/Troms)", city: "Tromsø", centre: [69.6492, 18.9553], zoom: 12 },
  { id: "INN", name: "Innlandstrafikk (Hamar/Innlandet)", city: "Hamar", centre: [60.7945, 11.0680], zoom: 12 },
  { id: "NOR", name: "Reis Nordland (Bodø)", city: "Bodø", centre: [67.2804, 14.4049], zoom: 12 },
  { id: "FIN", name: "Snelandia (Alta/Finnmark)", city: "Alta", centre: [69.9689, 23.2716], zoom: 12 }
];
globalThis.DEFAULT_REGION = "SKY";
