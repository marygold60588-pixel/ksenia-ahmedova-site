const SITE_URL = "https://ksenia-ahmedova.ru/";

const INTENTS = {
  diagnosis: "Диагностика сценария",
  consultation: "Консультация",
  gift: "Гайд",
  personal_review: "Личный письменный разбор",
};

const CHANNELS = {
  telegram: "Telegram",
  max: "MAX",
  email: "Email",
};

export function channelLabel(channel) {
  return CHANNELS[channel] || channel || "не указан";
}

export function formatLeadText(lead) {
  const source = lead.createdAt ? new Date(lead.createdAt) : new Date();
  const when = Number.isNaN(source.getTime())
    ? new Date().toLocaleString("ru-RU", { timeZone: "Europe/Moscow" })
    : source.toLocaleString("ru-RU", { timeZone: "Europe/Moscow" });

  const idLine = lead.id ? `ID: ${lead.id}` : null;

  if (lead.intent === "personal_review") {
    return [
      "Новая заявка — личный письменный разбор",
      "",
      `Имя: ${lead.name}`,
      `Контакт: ${lead.contact}`,
      "Источник: практика «Не отказываться от себя»",
      `Дата: ${when}`,
      ...(idLine ? [idLine] : []),
    ].join("\n");
  }

  return [
    "Новая заявка с сайта",
    "",
    `Имя: ${lead.name}`,
    `Контакт: ${lead.contact}`,
    `Связь: ${channelLabel(lead.contactChannel)}`,
    `Запрос: ${INTENTS[lead.intent] || lead.intent || "не указан"}`,
    `Сообщение: ${lead.message || "не указано"}`,
    "",
    `Страница: ${SITE_URL}`,
    `Дата/время: ${when}`,
    ...(idLine ? [idLine] : []),
  ].join("\n");
}
