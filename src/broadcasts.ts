/**
 * BLACK FRIDAY 2026: THE THREE MESSAGES (2.4.3), in every app language.
 *
 * `open` (27 Nov) and `last` (1 Dec, "take it now") are promotional: they go only to accounts
 * that may receive offers (see `offersAllowed`) and that have not already said
 * yes or taken the month. `started` (1 Dec) is the month somebody asked for
 * arriving, so it goes to everybody who said yes or took it, offers or not.
 */
export const BROADCASTS = ['open', 'last', 'started'] as const;
export type Broadcast = (typeof BROADCASTS)[number];

export const BROADCAST_TEXT: Record<Broadcast, Record<string, string>> = {
  open: {
    en: 'Black Friday at OpenTV: a free month of Plus, 1 December to 1 January. No card, nothing renews. Say yes in your Profile.',
    ar: 'الجمعة السوداء في OpenTV: شهر Plus مجانًا، من 1 ديسمبر حتى 1 يناير. بدون بطاقة، ولا يتجدد شيء. وافق من ملفك الشخصي.',
    de: 'Black Friday bei OpenTV: ein Gratismonat Plus, vom 1. Dezember bis 1. Januar. Keine Karte, nichts verlängert sich. Sag in deinem Profil zu.',
    es: 'Black Friday en OpenTV: un mes gratis de Plus, del 1 de diciembre al 1 de enero. Sin tarjeta y sin renovaciones. Apúntate en tu perfil.',
    fr: 'Black Friday chez OpenTV : un mois de Plus offert, du 1er décembre au 1er janvier. Sans carte, rien ne se renouvelle. Dites oui depuis votre profil.',
    it: 'Black Friday su OpenTV: un mese di Plus gratis, dal 1° dicembre al 1° gennaio. Niente carta, nessun rinnovo. Aderisci dal tuo profilo.',
    pl: 'Black Friday w OpenTV: darmowy miesiąc Plus, od 1 grudnia do 1 stycznia. Bez karty i bez odnowień. Zapisz się w swoim profilu.',
    'pt-BR': 'Black Friday no OpenTV: um mês de Plus grátis, de 1º de dezembro a 1º de janeiro. Sem cartão, nada é renovado. Confirme no seu perfil.',
    tr: "OpenTV'de Black Friday: 1 Aralık'tan 1 Ocak'a kadar bir ay ücretsiz Plus. Kart yok, yenileme yok. Profilinden katıl.",
  },
  last: {
    en: 'From today, Plus is free until 1 January. Take your month in your Profile: no card, nothing to cancel.',
    ar: 'من اليوم، Plus مجاني حتى 1 يناير. خذ شهرك من ملفك الشخصي: بدون بطاقة، ولا شيء لإلغائه.',
    de: 'Ab heute ist Plus bis 1. Januar gratis. Hol dir deinen Monat in deinem Profil: keine Karte, nichts zu kündigen.',
    es: 'Desde hoy, Plus es gratis hasta el 1 de enero. Consigue tu mes en tu perfil: sin tarjeta y sin nada que cancelar.',
    fr: "Dès aujourd'hui, Plus est offert jusqu'au 1er janvier. Prenez votre mois depuis votre profil : sans carte, rien à résilier.",
    it: 'Da oggi Plus è gratis fino al 1° gennaio. Prendi il tuo mese dal profilo: niente carta, nulla da disdire.',
    pl: 'Od dziś Plus jest za darmo do 1 stycznia. Odbierz swój miesiąc w profilu: bez karty i bez anulowania.',
    'pt-BR': 'A partir de hoje, o Plus é grátis até 1º de janeiro. Pegue seu mês no seu perfil: sem cartão, nada para cancelar.',
    tr: "Bugünden itibaren Plus 1 Ocak'a kadar ücretsiz. Ayını profilinden al: kart yok, iptal edilecek bir şey yok.",
  },
  started: {
    en: 'Your free month of Plus is here. Every Plus feature is yours until 1 January. Enjoy it!',
    ar: 'وصل شهر Plus المجاني. كل ميزات Plus لك حتى 1 يناير. استمتع!',
    de: 'Dein Gratismonat Plus ist da. Alle Plus-Funktionen gehören dir bis 1. Januar. Viel Spaß!',
    es: 'Tu mes gratis de Plus ya está aquí. Todas las funciones de Plus son tuyas hasta el 1 de enero. ¡Disfrútalo!',
    fr: "Votre mois de Plus offert est là. Toutes les fonctions Plus sont à vous jusqu'au 1er janvier. Profitez-en !",
    it: 'Il tuo mese di Plus gratis è arrivato. Tutte le funzioni Plus sono tue fino al 1° gennaio. Buona visione!',
    pl: 'Twój darmowy miesiąc Plus już jest. Wszystkie funkcje Plus są Twoje do 1 stycznia. Miłego oglądania!',
    'pt-BR': 'Seu mês de Plus grátis chegou. Todos os recursos do Plus são seus até 1º de janeiro. Aproveite!',
    tr: "Ücretsiz Plus ayın geldi. Tüm Plus özellikleri 1 Ocak'a kadar senin. Keyfini çıkar!",
  },
};

/**
 * MAY THIS PHONE RECEIVE AN OFFER. Apple (guideline 4.5.4) allows a
 * promotional push only after an explicit yes, so an iPhone needs `offers_push
 * = 1`. Android reads "never answered" as yes; the Settings switch turns it off.
 */
export const OFFERS_ALLOWED_SQL = "(p.offers_push = 1 OR (t.platform = 'android' AND p.offers_push IS NULL))";
