export function getCancelledRequestLabel(reason?: string | null) {
  if (reason === 'Заявка отменена автоматически: цикл сертификации завершён.') {
    return 'Отменено при завершении цикла';
  }
  if (reason?.includes('сотрудничество завершено')) {
    return 'Отменено при завершении сотрудничества';
  }
  return null;
}
