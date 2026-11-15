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
    en: 'Black Friday at OpenTV: a free month of Plus, 1 December to 1 January. No card, nothing renews. Tap to say yes.',
    ar: 'الجمعة السوداء في OpenTV: شهر Plus مجانًا، من 1 ديسمبر حتى 1 يناير. بدون بطاقة، ولا يتجدد شيء. اضغط للموافقة.',
    de: 'Black Friday bei OpenTV: ein Gratismonat Plus, vom 1. Dezember bis 1. Januar. Keine Karte, nichts verlängert sich. Tippe, um zuzusagen.',
    es: 'Black Friday en OpenTV: un mes gratis de Plus, del 1 de diciembre al 1 de enero. Sin tarjeta y sin renovaciones. Toca para apuntarte.',
    fr: 'Black Friday chez OpenTV : un mois de Plus offert, du 1er décembre au 1er janvier. Sans carte, rien ne se renouvelle. Touchez pour dire oui.',
    it: 'Black Friday su OpenTV: un mese di Plus gratis, dal 1° dicembre al 1° gennaio. Niente carta, nessun rinnovo. Tocca per aderire.',
    pl: 'Black Friday w OpenTV: darmowy miesiąc Plus, od 1 grudnia do 1 stycznia. Bez karty i bez odnowień. Dotknij, aby się zapisać.',
    'pt-BR': 'Black Friday no OpenTV: um mês de Plus grátis, de 1º de dezembro a 1º de janeiro. Sem cartão, nada é renovado. Toque para confirmar.',
    tr: "OpenTV'de Black Friday: 1 Aralık'tan 1 Ocak'a kadar bir ay ücretsiz Plus. Kart yok, yenileme yok. Katılmak için dokun.",
  },
  last: {
    en: 'From today, Plus is free until 1 January. Tap to take your month: no card, nothing to cancel.',
    ar: 'من اليوم، Plus مجاني حتى 1 يناير. اضغط لتأخذ شهرك: بدون بطاقة، ولا شيء لإلغائه.',
    de: 'Ab heute ist Plus bis 1. Januar gratis. Tippe, um deinen Monat zu holen: keine Karte, nichts zu kündigen.',
    es: 'Desde hoy, Plus es gratis hasta el 1 de enero. Toca para conseguir tu mes: sin tarjeta y sin nada que cancelar.',
    fr: "Dès aujourd'hui, Plus est offert jusqu'au 1er janvier. Touchez pour prendre votre mois : sans carte, rien à résilier.",
    it: 'Da oggi Plus è gratis fino al 1° gennaio. Tocca per prendere il tuo mese: niente carta, nulla da disdire.',
    pl: 'Od dziś Plus jest za darmo do 1 stycznia. Dotknij, aby odebrać swój miesiąc: bez karty i bez anulowania.',
    'pt-BR': 'A partir de hoje, o Plus é grátis até 1º de janeiro. Toque para pegar seu mês: sem cartão, nada para cancelar.',
    tr: "Bugünden itibaren Plus 1 Ocak'a kadar ücretsiz. Ayını almak için dokun: kart yok, iptal edilecek bir şey yok.",
  },
  started: {
    en: 'Your free month of Plus is here. Enjoy it!',
    ar: 'وصل شهر Plus المجاني. استمتع!',
    de: 'Dein Gratismonat Plus ist da. Viel Spaß!',
    es: 'Tu mes gratis de Plus ya está aquí. ¡Disfrútalo!',
    fr: "Votre mois de Plus offert est là. Profitez-en !",
    it: 'Il tuo mese di Plus gratis è arrivato. Buona visione!',
    pl: 'Twój darmowy miesiąc Plus już jest. Miłego oglądania!',
    'pt-BR': 'Seu mês de Plus grátis chegou. Aproveite!',
    tr: "Ücretsiz Plus ayın geldi. Keyfini çıkar!",
  },
};

/**
 * MAY THIS PHONE RECEIVE AN OFFER. Apple (guideline 4.5.4) allows a
 * promotional push only after an explicit yes, so an iPhone needs `offers_push
 * = 1`. Android reads "never answered" as yes; the Settings switch turns it off.
 */
export const OFFERS_ALLOWED_SQL = "(p.offers_push = 1 OR (t.platform = 'android' AND p.offers_push IS NULL))";
