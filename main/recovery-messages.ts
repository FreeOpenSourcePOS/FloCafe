/**
 * Localized main-process recovery dialog strings for renderer crashes and sustained hangs.
 *
 * Kept self-contained in main/ (like status-messages.ts) so dialogs stay localized in
 * packaged offline builds even when the renderer is frozen or crashed.
 */

import { resolveStatusLanguage } from './status-messages';

export interface RecoveryMessages {
  readonly unresponsiveTitle: string;
  readonly unresponsiveMessage: string;
  readonly unresponsiveDetail: string;
  readonly waitButton: string;
  readonly reloadScreenButton: string;
  readonly crashTitle: string;
  readonly crashMessage: string;
  readonly crashDetailLabel: string;
  readonly crashOkButton: string;
}

const en: RecoveryMessages = {
  unresponsiveTitle: 'Screen Not Responding',
  unresponsiveMessage: 'The display is taking longer than expected to respond.',
  unresponsiveDetail:
    'You can wait a bit longer or reload the screen. Reloading only refreshes the display - your local POS server and active shift remain intact.',
  waitButton: 'Wait',
  reloadScreenButton: 'Reload Screen',
  crashTitle: 'Screen Restarting',
  crashMessage:
    'The screen closed unexpectedly and will reopen. Your local POS server and active shift are safe.',
  crashDetailLabel: 'Reason',
  crashOkButton: 'OK',
};

const TABLES: Record<string, RecoveryMessages> = {
  en,
  ar: {
    unresponsiveTitle: 'الشاشة لا تستجيب',
    unresponsiveMessage: 'تستغرق الشاشة وقتًا أطول من المتوقع للاستجابة.',
    unresponsiveDetail:
      'يمكنك الانتظار قليلًا أو إعادة تحميل الشاشة. تؤدي إعادة التحميل إلى تحديث الواجهة فقط بينما يبقى الخادم المحلي والوردية النشطة سليمين.',
    waitButton: 'انتظار',
    reloadScreenButton: 'إعادة تحميل الشاشة',
    crashTitle: 'إعادة تشغيل الشاشة',
    crashMessage: 'أُغلقت الشاشة بشكل غير متوقع وستُفتح مجددًا. الخادم المحلي والوردية النشطة بأمان.',
    crashDetailLabel: 'السبب',
    crashOkButton: 'حسنًا',
  },
  bn: {
    unresponsiveTitle: 'স্ক্রিন সাড়া দিচ্ছে না',
    unresponsiveMessage: 'স্ক্রিনটি সাড়া দিতে প্রত্যাশার চেয়ে বেশি সময় নিচ্ছে।',
    unresponsiveDetail:
      'আপনি আরও কিছুক্ষণ অপেক্ষা করতে পারেন বা স্ক্রিন রিলোড করতে পারেন। রিলোড করলে শুধু ডিসপ্লে রিফ্রেশ হয় - আপনার লোকাল POS সার্ভার ও সক্রিয় শিফট অক্ষত থাকে।',
    waitButton: 'অপেক্ষা করুন',
    reloadScreenButton: 'স্ক্রিন রিলোড করুন',
    crashTitle: 'স্ক্রিন পুনরায় চালু হচ্ছে',
    crashMessage:
      'স্ক্রিনটি অপ্রত্যাশিতভাবে বন্ধ হয়ে গেছে এবং আবার খুলবে। আপনার লোকাল POS সার্ভার ও সক্রিয় শিফট নিরাপদ আছে।',
    crashDetailLabel: 'কারণ',
    crashOkButton: 'ঠিক আছে',
  },
  de: {
    unresponsiveTitle: 'Bildschirm reagiert nicht',
    unresponsiveMessage: 'Die Anzeige reagiert langsamer als erwartet.',
    unresponsiveDetail:
      'Sie können noch warten oder den Bildschirm neu laden. Beim Neuladen wird nur die Ansicht aktualisiert - Ihr lokaler POS-Server und die laufende Schicht bleiben unberührt.',
    waitButton: 'Warten',
    reloadScreenButton: 'Bildschirm neu laden',
    crashTitle: 'Bildschirm wird neu gestartet',
    crashMessage:
      'Die Anzeige wurde unerwartet geschlossen und wird neu geöffnet. Ihr lokaler POS-Server und die aktive Schicht sind sicher.',
    crashDetailLabel: 'Grund',
    crashOkButton: 'OK',
  },
  es: {
    unresponsiveTitle: 'La pantalla no responde',
    unresponsiveMessage: 'La pantalla está tardando más de lo esperado en responder.',
    unresponsiveDetail:
      'Puedes esperar un poco más o recargar la pantalla. Recargar solo actualiza la vista; tu servidor POS local y el turno activo permanecen intactos.',
    waitButton: 'Esperar',
    reloadScreenButton: 'Recargar pantalla',
    crashTitle: 'Reiniciando pantalla',
    crashMessage:
      'La pantalla se cerró inesperadamente y volverá a abrirse. Tu servidor POS local y el turno activo están a salvo.',
    crashDetailLabel: 'Motivo',
    crashOkButton: 'Aceptar',
  },
  fa: {
    unresponsiveTitle: 'صفحه پاسخ نمی‌دهد',
    unresponsiveMessage: 'پاسخ‌گویی صفحه بیش از حد انتظار طول کشیده است.',
    unresponsiveDetail:
      'می‌توانید کمی بیشتر منتظر بمانید یا صفحه را دوباره بارگذاری کنید. بارگذاری مجدد فقط نمایشگر را تازه می‌کند و سرور محلی POS و شیفت فعال دست‌نخورده می‌مانند.',
    waitButton: 'صبر کردن',
    reloadScreenButton: 'بارگذاری مجدد صفحه',
    crashTitle: 'راه‌اندازی مجدد صفحه',
    crashMessage:
      'صفحه به‌طور غیرمنتظره بسته شد و دوباره باز می‌شود. سرور محلی POS و شیفت فعال در امان هستند.',
    crashDetailLabel: 'دلیل',
    crashOkButton: 'تأیید',
  },
  fil: {
    unresponsiveTitle: 'Hindi Tumutugon ang Screen',
    unresponsiveMessage: 'Mas matagal kaysa inaasahan bago tumugon ang display.',
    unresponsiveDetail:
      'Maaari kang maghintay pa nang kaunti o i-reload ang screen. Ang pag-reload ay nagre-refresh lamang ng display - nananatiling ligtas ang iyong lokal na POS server at aktibong shift.',
    waitButton: 'Maghintay',
    reloadScreenButton: 'I-reload ang Screen',
    crashTitle: 'Nire-restart ang Screen',
    crashMessage:
      'Biglang nagsara ang screen at muling bubuksan. Ligtas ang iyong lokal na POS server at aktibong shift.',
    crashDetailLabel: 'Dahilan',
    crashOkButton: 'OK',
  },
  fr: {
    unresponsiveTitle: "L'écran ne répond pas",
    unresponsiveMessage: "L'affichage met plus de temps que prévu à répondre.",
    unresponsiveDetail:
      "Vous pouvez patienter encore un peu ou recharger l'écran. Le rechargement actualise uniquement l'affichage : votre serveur POS local et votre service en cours restent intacts.",
    waitButton: 'Attendre',
    reloadScreenButton: "Recharger l'écran",
    crashTitle: "Redémarrage de l'écran",
    crashMessage:
      "L'écran s'est fermé de manière inattendue et va se rouvrir. Votre serveur POS local et votre service actif sont en sécurité.",
    crashDetailLabel: 'Raison',
    crashOkButton: 'OK',
  },
  ha: {
    unresponsiveTitle: 'Allon Ba Ya Amsa',
    unresponsiveMessage: 'Allon yana ɗaukar lokaci fiye da yadda ake tsammani kafin ya amsa.',
    unresponsiveDetail:
      'Kuna iya jira kaɗan ko ku sake loda allon. Sake lodawa yana sabunta allon ne kawai - uwar garken POS na gida da aikin da ke gudana suna nan daram.',
    waitButton: 'Jira',
    reloadScreenButton: 'Sake Loda Allo',
    crashTitle: 'Ana Sake Kunna Allo',
    crashMessage:
      'Allon ya rufe ba zato ba tsammani kuma zai sake buɗewa. Uwar garken POS na gida da aikin da ke gudana suna cikin aminci.',
    crashDetailLabel: 'Dalili',
    crashOkButton: 'To',
  },
  hi: {
    unresponsiveTitle: 'स्क्रीन प्रतिक्रिया नहीं दे रही है',
    unresponsiveMessage: 'डिस्प्ले को प्रतिक्रिया देने में अपेक्षा से अधिक समय लग रहा है।',
    unresponsiveDetail:
      'आप थोड़ा और प्रतीक्षा कर सकते हैं या स्क्रीन रीलोड कर सकते हैं। रीलोड करने से केवल डिस्प्ले रीफ्रेश होता है - आपका लोकल POS सर्वर और सक्रिय शिफ्ट सुरक्षित रहते हैं।',
    waitButton: 'प्रतीक्षा करें',
    reloadScreenButton: 'स्क्रीन रीलोड करें',
    crashTitle: 'स्क्रीन पुनः आरंभ हो रही है',
    crashMessage:
      'स्क्रीन अप्रत्याशित रूप से बंद हो गई और फिर से खुलेगी। आपका लोकल POS सर्वर और सक्रिय शिफ्ट सुरक्षित हैं।',
    crashDetailLabel: 'कारण',
    crashOkButton: 'ठीक है',
  },
  id: {
    unresponsiveTitle: 'Layar Tidak Merespons',
    unresponsiveMessage: 'Tampilan membutuhkan waktu lebih lama dari biasanya untuk merespons.',
    unresponsiveDetail:
      'Anda dapat menunggu sebentar lagi atau memuat ulang layar. Memuat ulang hanya menyegarkan tampilan - server POS lokal dan shift aktif Anda tetap aman.',
    waitButton: 'Tunggu',
    reloadScreenButton: 'Muat Ulang Layar',
    crashTitle: 'Memulai Ulang Layar',
    crashMessage:
      'Layar tertutup secara tak terduga dan akan dibuka kembali. Server POS lokal dan shift aktif Anda aman.',
    crashDetailLabel: 'Alasan',
    crashOkButton: 'OK',
  },
  it: {
    unresponsiveTitle: 'Lo schermo non risponde',
    unresponsiveMessage: 'La schermata sta impiegando più tempo del previsto a rispondere.',
    unresponsiveDetail:
      'Puoi attendere ancora un momento o ricaricare lo schermo. Il ricaricamento aggiorna solo la schermata: il server POS locale e il turno attivo restano intatti.',
    waitButton: 'Attendi',
    reloadScreenButton: 'Ricarica schermo',
    crashTitle: 'Riavvio dello schermo',
    crashMessage:
      'La schermata si è chiusa in modo imprevisto e verrà riaperta. Il server POS locale e il turno attivo sono al sicuro.',
    crashDetailLabel: 'Motivo',
    crashOkButton: 'OK',
  },
  ja: {
    unresponsiveTitle: '画面が応答していません',
    unresponsiveMessage: '画面の応答に通常より時間がかかっています。',
    unresponsiveDetail:
      'もう少し待機するか、画面を再読み込みできます。再読み込みは表示のみを更新し、ローカルPOSサーバーと稼働中のシフトはそのまま維持されます。',
    waitButton: '待機',
    reloadScreenButton: '画面を再読み込み',
    crashTitle: '画面を再起動しています',
    crashMessage:
      '画面が予期せず閉じられたため再度開きます。ローカルPOSサーバーと稼働中のシフトは安全です。',
    crashDetailLabel: '理由',
    crashOkButton: 'OK',
  },
  jv: {
    unresponsiveTitle: 'Layar Ora Nanggapi',
    unresponsiveMessage: 'Tampilan mbutuhake wektu luwih suwe tinimbang biasane kanggo nanggapi.',
    unresponsiveDetail:
      'Sampeyan bisa ngenteni sedhela maneh utawa muat ulang layar. Muat ulang mung nyegerake tampilan - server POS lokal lan shift aktif sampeyan tetep aman.',
    waitButton: 'Enteni',
    reloadScreenButton: 'Muat Ulang Layar',
    crashTitle: 'Miwiti Ulang Layar',
    crashMessage:
      'Layar nutup kanthi ora dikarepake lan bakal dibukak maneh. Server POS lokal lan shift aktif sampeyan aman.',
    crashDetailLabel: 'Alesan',
    crashOkButton: 'OK',
  },
  ko: {
    unresponsiveTitle: '화면이 응답하지 않음',
    unresponsiveMessage: '화면 응답이 평소보다 오래 걸리고 있습니다.',
    unresponsiveDetail:
      '잠시 더 기다리거나 화면을 새로고침할 수 있습니다. 새로고침은 화면만 갱신하며 로컬 POS 서버와 진행 중인 근무는 그대로 유지됩니다.',
    waitButton: '대기',
    reloadScreenButton: '화면 새로고침',
    crashTitle: '화면 다시 시작 중',
    crashMessage:
      '화면이 예기치 않게 닫혔으며 다시 열립니다. 로컬 POS 서버와 진행 중인 근무는 안전합니다.',
    crashDetailLabel: '사유',
    crashOkButton: '확인',
  },
  mr: {
    unresponsiveTitle: 'स्क्रीन प्रतिसाद देत नाही',
    unresponsiveMessage: 'डिस्प्लेला प्रतिसाद देण्यासाठी अपेक्षेपेक्षा जास्त वेळ लागत आहे.',
    unresponsiveDetail:
      'तुम्ही आणखी थोडा वेळ थांबू शकता किंवा स्क्रीन रीलोड करू शकता. रीलोड केल्याने फक्त डिस्प्ले रिफ्रेश होतो - तुमचा लोकल POS सर्व्हर आणि सक्रिय शिफ्ट सुरक्षित राहतात.',
    waitButton: 'थांबा',
    reloadScreenButton: 'स्क्रीन रीलोड करा',
    crashTitle: 'स्क्रीन पुन्हा सुरू होत आहे',
    crashMessage:
      'स्क्रीन अनपेक्षितपणे बंद झाली आणि पुन्हा उघडेल. तुमचा लोकल POS सर्व्हर आणि सक्रिय शिफ्ट सुरक्षित आहेत.',
    crashDetailLabel: 'कारण',
    crashOkButton: 'ठीक आहे',
  },
  ne: {
    unresponsiveTitle: 'स्क्रिनले प्रतिक्रिया दिएको छैन',
    unresponsiveMessage: 'डिस्प्लेले प्रतिक्रिया दिन अपेक्षाभन्दा बढी समय लिइरहेको छ।',
    unresponsiveDetail:
      'तपाईं अलि बेर पर्खन वा स्क्रिन रिलोड गर्न सक्नुहुन्छ। रिलोड गर्दा डिस्प्ले मात्र रिफ्रेस हुन्छ - तपाईंको लोकल POS सर्भर र सक्रिय सिफ्ट सुरक्षित रहन्छन्।',
    waitButton: 'पर्खनुहोस्',
    reloadScreenButton: 'स्क्रिन रिलोड गर्नुहोस्',
    crashTitle: 'स्क्रिन पुनः सुरु हुँदैछ',
    crashMessage:
      'स्क्रिन अप्रत्याशित रूपमा बन्द भयो र फेरि खुल्नेछ। तपाईंको लोकल POS सर्भर र सक्रिय सिफ्ट सुरक्षित छन्।',
    crashDetailLabel: 'कारण',
    crashOkButton: 'ठीक छ',
  },
  nl: {
    unresponsiveTitle: 'Scherm reageert niet',
    unresponsiveMessage: 'Het scherm doet er langer over dan verwacht om te reageren.',
    unresponsiveDetail:
      'Je kunt even wachten of het scherm opnieuw laden. Opnieuw laden ververst alleen de weergave - je lokale POS-server en actieve dienst blijven intact.',
    waitButton: 'Wachten',
    reloadScreenButton: 'Scherm opnieuw laden',
    crashTitle: 'Scherm wordt opnieuw gestart',
    crashMessage:
      'Het scherm is onverwacht gesloten en wordt opnieuw geopend. Je lokale POS-server en actieve dienst zijn veilig.',
    crashDetailLabel: 'Reden',
    crashOkButton: 'OK',
  },
  pa: {
    unresponsiveTitle: 'ਸਕ੍ਰੀਨ ਜਵਾਬ ਨਹੀਂ ਦੇ ਰਹੀ',
    unresponsiveMessage: 'ਡਿਸਪਲੇ ਨੂੰ ਜਵਾਬ ਦੇਣ ਵਿੱਚ ਉਮੀਦ ਤੋਂ ਵੱਧ ਸਮਾਂ ਲੱਗ ਰਿਹਾ ਹੈ।',
    unresponsiveDetail:
      'ਤੁਸੀਂ ਥੋੜ੍ਹੀ ਹੋਰ ਉਡੀਕ ਕਰ ਸਕਦੇ ਹੋ ਜਾਂ ਸਕ੍ਰੀਨ ਰੀਲੋਡ ਕਰ ਸਕਦੇ ਹੋ। ਰੀਲੋਡ ਕਰਨ ਨਾਲ ਸਿਰਫ਼ ਡਿਸਪਲੇ ਰਿਫ੍ਰੈਸ਼ ਹੁੰਦਾ ਹੈ - ਤੁਹਾਡਾ ਲੋਕਲ POS ਸਰਵਰ ਅਤੇ ਸਰਗਰਮ ਸ਼ਿਫਟ ਸੁਰੱਖਿਅਤ ਰਹਿੰਦੇ ਹਨ।',
    waitButton: 'ਉਡੀਕ ਕਰੋ',
    reloadScreenButton: 'ਸਕ੍ਰੀਨ ਰੀਲੋਡ ਕਰੋ',
    crashTitle: 'ਸਕ੍ਰੀਨ ਮੁੜ-ਚਾਲੂ ਹੋ ਰਹੀ ਹੈ',
    crashMessage: 'ਸਕ੍ਰੀਨ ਅਚਾਨਕ ਬੰਦ ਹੋ ਗਈ ਅਤੇ ਦੁਬਾਰਾ ਖੁੱਲ੍ਹੇਗੀ। ਤੁਹਾਡਾ ਲੋਕਲ POS ਸਰਵਰ ਅਤੇ ਸਰਗਰਮ ਸ਼ਿਫਟ ਸੁਰੱਖਿਅਤ ਹਨ।',
    crashDetailLabel: 'ਕਾਰਨ',
    crashOkButton: 'ਠੀਕ ਹੈ',
  },
  pt: {
    unresponsiveTitle: 'A tela não está respondendo',
    unresponsiveMessage: 'A exibição está demorando mais do que o esperado para responder.',
    unresponsiveDetail:
      'Você pode aguardar um pouco mais ou recarregar a tela. Recarregar atualiza apenas a interface - o servidor POS local e o turno ativo permanecem intactos.',
    waitButton: 'Aguardar',
    reloadScreenButton: 'Recarregar tela',
    crashTitle: 'Reiniciando a tela',
    crashMessage:
      'A tela foi fechada inesperadamente e será reaberta. O servidor POS local e o turno ativo estão seguros.',
    crashDetailLabel: 'Motivo',
    crashOkButton: 'OK',
  },
  ru: {
    unresponsiveTitle: 'Экран не отвечает',
    unresponsiveMessage: 'Интерфейс отвечает дольше обычного.',
    unresponsiveDetail:
      'Вы можете подождать ещё немного или перезагрузить экран. Перезагрузка обновит только отображение — локальный POS-сервер и активная смена останутся в сохранности.',
    waitButton: 'Подождать',
    reloadScreenButton: 'Перезагрузить экран',
    crashTitle: 'Перезапуск экрана',
    crashMessage:
      'Экран неожиданно закрылся и откроется снова. Локальный POS-сервер и активная смена в безопасности.',
    crashDetailLabel: 'Причина',
    crashOkButton: 'ОК',
  },
  sq: {
    unresponsiveTitle: 'Ekrani nuk po përgjigjet',
    unresponsiveMessage: 'Ekrani po vonon më shumë se zakonisht për t’u përgjigjur.',
    unresponsiveDetail:
      'Mund të prisni edhe pak ose të ringarkoni ekranin. Ringarkimi rifreskon vetëm pamjen - serveri lokal POS dhe turni aktiv mbeten të paprekur.',
    waitButton: 'Prit',
    reloadScreenButton: 'Ringarko ekranin',
    crashTitle: 'Ekrani po riniset',
    crashMessage:
      'Ekrani u mbyll papritur dhe do të rihapet. Serveri lokal POS dhe turni aktiv janë të sigurt.',
    crashDetailLabel: 'Arsyeja',
    crashOkButton: 'Në rregull',
  },
  sw: {
    unresponsiveTitle: 'Skrini Haijibu',
    unresponsiveMessage: 'Skrini inachukua muda mrefu kuliko kawaida kujibu.',
    unresponsiveDetail:
      'Unaweza kusubiri kidogo au kupakia upya skrini. Kupakia upya huburudisha mwonekano pekee - seva yako ya ndani ya POS na zamu inayoendelea zinasalia salama.',
    waitButton: 'Subiri',
    reloadScreenButton: 'Pakia Upya Skrini',
    crashTitle: 'Skrini Inawashwa Upya',
    crashMessage:
      'Skrini ilifungwa bila kutarajiwa na itafunguliwa tena. Seva yako ya ndani ya POS na zamu inayoendelea ziko salama.',
    crashDetailLabel: 'Sababu',
    crashOkButton: 'Sawa',
  },
  ta: {
    unresponsiveTitle: 'திரை பதிலளிக்கவில்லை',
    unresponsiveMessage: 'திரை பதிலளிக்க எதிர்பார்த்ததை விட அதிக நேரம் எடுக்கிறது.',
    unresponsiveDetail:
      'நீங்கள் சிறிது நேரம் காத்திருக்கலாம் அல்லது திரையை மீண்டும் ஏற்றலாம். மீண்டும் ஏற்றுவது காட்சியை மட்டுமே புதுப்பிக்கும் - உங்கள் உள்ளூர் POS சேவையகம் மற்றும் செயலில் உள்ள ஷிஃப்ட் பாதுகாப்பாக இருக்கும்.',
    waitButton: 'காத்திரு',
    reloadScreenButton: 'திரையை மீண்டும் ஏற்று',
    crashTitle: 'திரை மீண்டும் தொடங்குகிறது',
    crashMessage:
      'திரை எதிர்பாராதவிதமாக மூடப்பட்டது, மீண்டும் திறக்கப்படும். உங்கள் உள்ளூர் POS சேவையகம் மற்றும் செயலில் உள்ள ஷிஃப்ட் பாதுகாப்பாக உள்ளன.',
    crashDetailLabel: 'காரணம்',
    crashOkButton: 'சரி',
  },
  te: {
    unresponsiveTitle: 'స్క్రీన్ స్పందించడం లేదు',
    unresponsiveMessage: 'డిస్ప్లే స్పందించడానికి ఆశించిన దానికంటే ఎక్కువ సమయం పడుతోంది.',
    unresponsiveDetail:
      'మీరు మరికొంతసేపు వేచి ఉండవచ్చు లేదా స్క్రీన్ను రీలోడ్ చేయవచ్చు. రీలోడ్ చేయడం డిస్ప్లేను మాత్రమే రిఫ్రెష్ చేస్తుంది - మీ లోకల్ POS సర్వర్ మరియు యాక్టివ్ షిఫ్ట్ సురక్షితంగా ఉంటాయి.',
    waitButton: 'వేచి ఉండండి',
    reloadScreenButton: 'స్క్రీన్ రీలోడ్ చేయండి',
    crashTitle: 'స్క్రీన్ పునఃప్రారంభమవుతోంది',
    crashMessage:
      'స్క్రీన్ అనుకోకుండా మూసివేయబడింది మరియు మళ్లీ తెరుచుకుంటుంది. మీ లోకల్ POS సర్వర్ మరియు యాక్టివ్ షిఫ్ట్ సురక్షితంగా ఉన్నాయి.',
    crashDetailLabel: 'కారణం',
    crashOkButton: 'సరే',
  },
  th: {
    unresponsiveTitle: 'หน้าจอไม่ตอบสนอง',
    unresponsiveMessage: 'หน้าจอใช้เวลาตอบสนองนานกว่าปกติ',
    unresponsiveDetail:
      'คุณสามารถรอสักครู่หรือโหลดหน้าจอใหม่ได้ การโหลดใหม่จะรีเฟรชเฉพาะหน้าจอ โดยเซิร์ฟเวอร์ POS ภายในเครื่องและกะที่เปิดอยู่จะยังคงปลอดภัย',
    waitButton: 'รอต่อไป',
    reloadScreenButton: 'โหลดหน้าจอใหม่',
    crashTitle: 'กำลังเปิดหน้าจอใหม่',
    crashMessage:
      'หน้าจอปิดลงอย่างไม่คาดคิดและกำลังจะเปิดขึ้นใหม่ เซิร์ฟเวอร์ POS ภายในเครื่องและกะที่เปิดอยู่ของคุณปลอดภัยดี',
    crashDetailLabel: 'สาเหตุ',
    crashOkButton: 'ตกลง',
  },
  tr: {
    unresponsiveTitle: 'Ekran Yanıt Vermiyor',
    unresponsiveMessage: 'Ekranın yanıt vermesi beklenenden uzun sürüyor.',
    unresponsiveDetail:
      'Biraz daha bekleyebilir veya ekranı yeniden yükleyebilirsiniz. Yeniden yükleme yalnızca görüntüyü yeniler; yerel POS sunucunuz ve aktif vardiyanız etkilenmez.',
    waitButton: 'Bekle',
    reloadScreenButton: 'Ekranı Yeniden Yükle',
    crashTitle: 'Ekran Yeniden Başlatılıyor',
    crashMessage:
      'Ekran beklenmedik şekilde kapandı ve yeniden açılacak. Yerel POS sunucunuz ve aktif vardiyanız güvende.',
    crashDetailLabel: 'Neden',
    crashOkButton: 'Tamam',
  },
  uk: {
    unresponsiveTitle: 'Екран не відповідає',
    unresponsiveMessage: 'Інтерфейс відповідає довше, ніж очікувалося.',
    unresponsiveDetail:
      'Ви можете ще трохи зачекати або перезавантажити екран. Перезавантаження оновлює лише відображення — локальний POS-сервер і активна зміна залишаються недоторканими.',
    waitButton: 'Зачекати',
    reloadScreenButton: 'Перезавантажити екран',
    crashTitle: 'Перезапуск екрана',
    crashMessage:
      'Екран несподівано закрився і відкриється знову. Локальний POS-сервер та активна зміна в безпеці.',
    crashDetailLabel: 'Причина',
    crashOkButton: 'Гаразд',
  },
  ur: {
    unresponsiveTitle: 'اسکرین جواب نہیں دے رہی',
    unresponsiveMessage: 'ڈسپلے کو جواب دینے میں توقع سے زیادہ وقت لگ رہا ہے۔',
    unresponsiveDetail:
      'آپ تھوڑا اور انتظار کر سکتے ہیں یا اسکرین دوبارہ لوڈ کر سکتے ہیں۔ دوبارہ لوڈ کرنے سے صرف ڈسپلے تازہ ہوتا ہے - آپ کا لوکل POS سرور اور فعال شفٹ محفوظ رہتے ہیں۔',
    waitButton: 'انتظار کریں',
    reloadScreenButton: 'اسکرین دوبارہ لوڈ کریں',
    crashTitle: 'اسکرین دوبارہ شروع ہو رہی ہے',
    crashMessage:
      'اسکرین غیر متوقع طور پر بند ہو گئی اور دوبارہ کھلے گی۔ آپ کا لوکل POS سرور اور فعال شفٹ محفوظ ہیں۔',
    crashDetailLabel: 'وجہ',
    crashOkButton: 'ٹھیک ہے',
  },
  vi: {
    unresponsiveTitle: 'Màn hình không phản hồi',
    unresponsiveMessage: 'Màn hình đang mất nhiều thời gian phản hồi hơn dự kiến.',
    unresponsiveDetail:
      'Bạn có thể chờ thêm một chút hoặc tải lại màn hình. Tải lại chỉ làm mới giao diện - máy chủ POS cục bộ và ca làm việc hiện tại vẫn nguyên vẹn.',
    waitButton: 'Chờ',
    reloadScreenButton: 'Tải lại màn hình',
    crashTitle: 'Đang khởi động lại màn hình',
    crashMessage:
      'Màn hình đã đóng đột ngột và sẽ mở lại. Máy chủ POS cục bộ và ca làm việc hiện tại của bạn vẫn an toàn.',
    crashDetailLabel: 'Lý do',
    crashOkButton: 'OK',
  },
  zh: {
    unresponsiveTitle: '界面无响应',
    unresponsiveMessage: '屏幕响应时间比预期长。',
    unresponsiveDetail:
      '您可以再稍等片刻，或重新加载界面。重新加载仅会刷新显示页面，本地 POS 服务器和当前班次不会受到影响。',
    waitButton: '继续等待',
    reloadScreenButton: '重新加载界面',
    crashTitle: '正在重新打开界面',
    crashMessage: '界面意外关闭，即将重新打开。您的本地 POS 服务器和当前班次均安全无损。',
    crashDetailLabel: '原因',
    crashOkButton: '确定',
  },
  'zh-tw': {
    unresponsiveTitle: '畫面沒有回應',
    unresponsiveMessage: '畫面回應時間比預期長。',
    unresponsiveDetail:
      '您可以再稍候片刻，或重新載入畫面。重新載入僅會重新整理顯示頁面，本機 POS 伺服器與目前班別皆不受影響。',
    waitButton: '繼續等待',
    reloadScreenButton: '重新載入畫面',
    crashTitle: '正在重新開啟畫面',
    crashMessage: '畫面意外關閉，即將重新開啟。您的本機 POS 伺服器與目前班別皆安全無虞。',
    crashDetailLabel: '原因',
    crashOkButton: '確定',
  },
};

export const RECOVERY_LANGUAGES: readonly string[] = Object.keys(TABLES);

/** Returns localized recovery dialog strings, always falling back safely to English. */
export function getRecoveryMessages(
  languageOrGetter?: string | null | (() => string | null | undefined),
): RecoveryMessages {
  try {
    const raw = typeof languageOrGetter === 'function' ? languageOrGetter() : languageOrGetter;
    const resolved = resolveStatusLanguage(raw);
    return TABLES[resolved] ?? en;
  } catch {
    return en;
  }
}
