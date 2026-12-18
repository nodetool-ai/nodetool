# NodeTool

[![Stars](https://img.shields.io/github/stars/nodetool-ai/nodetool?style=social)](https://github.com/nodetool-ai/nodetool/stargazers)
[![Downloads](https://img.shields.io/github/downloads/nodetool-ai/nodetool/total?color=3fb950)](https://github.com/nodetool-ai/nodetool/releases)
[![Latest Release](https://img.shields.io/github/v/release/nodetool-ai/nodetool?display_name=tag&sort=semver)](https://github.com/nodetool-ai/nodetool/releases/latest)
[![Discord](https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/WmQTWZRcYE)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE.txt)

[English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · العربية

**صناعة الأفلام · الوكيل الذكي · سير العمل القائم على العقد**

**استوديو مفتوح المصدر للإبداع بالذكاء الاصطناعي، تتحكم فيه بنفسك.** خطّط اللقطات في القصة المصورة، وولّدها، ثم حرّر الفيديو على الخط الزمني مع إمكانية إعادة توليد كل لقطة على حدة. استخدم مفاتيح API الخاصة بك وادفع للمزوّد مباشرةً وفق أسعاره، أو شغّل نماذج النصوص والصور محليًا.

**[تنزيل NodeTool Studio](https://github.com/nodetool-ai/nodetool/releases/latest)** ·
**[تجربة النسخة السحابية الأولية](https://app.nodetool.ai)** ·
**[البدء السريع](#first-run-in-studio)** ·
**[دليل التثبيت بالعربية](docs/installation.ar.md)** ·
**[الوثائق](https://docs.nodetool.ai/)** ·
**[إعداد MCP](#mcp)** ·
**[المساهمة](#contributing)**

![من فكرة مكتوبة إلى حبكة وشخصيات وقصة مصورة ولقطات فيديو وفيلم مكتمل في NodeTool](marketing/public/hero-flow-readme.gif)

يمكن أن تتحول جملة واحدة إلى فيلم قصير: يضع الوكيل الذكي مخطط القصة، ويصمّم الشخصيات، ويرسم القصة المصورة، ويولّد المقاطع ويرتّبها في المونتاج.

يتوفر Studio مجانًا ومفتوح المصدر على macOS وWindows وLinux. سجّل الدخول باشتراك ChatGPT أو Claude لتشغيل الوكيل، أو أضف مفاتيح المزوّدين وادفع لهم مباشرةً دون رسوم إضافية من NodeTool.

## صناعة الأفلام

اكتب السيناريو، وخطّط كل لقطة في القصة المصورة، وحرّر المقاطع على الخط الزمني ضمن مشروع واحد. تحتوي القصة المصورة على صورة ثابتة لكل لقطة، ولا تُحوَّل إلى فيديو إلا اللقطات التي تعتمدها. تبلغ تكلفة صورة Seedream 5 Lite على Kie.ai نحو 0.03 دولار، وتبلغ تكلفة خمس ثوانٍ من Seedance 2 نحو 1.03 دولار، وفق الأسعار المنشورة في genspend.io في أغسطس 2026. احسم اختياراتك بالصور الثابتة أولًا، ثم حرّك النسخة المناسبة.

اربط سير عمل بمقطع على الخط الزمني. عند تغيير أحد المدخلات، يشير Studio إلى أن المقطع يحتاج إلى تحديث، ويمكنك إعادة توليده مع الاحتفاظ ببقية المونتاج.

يضم [معرض القصص المصورة](https://nodetool.ai/storyboards) أفلامًا مكتملة، مع الموجز الذي بدأ كل فيلم منه وتوجيهات الكاميرا والإخراج لكل لقطة. يشرح [دليل البدء في صناعة الأفلام](docs/getting-started.md) الخطوات بالتفصيل.

## الوكيل الذكي

صِف التعديل المطلوب بلغتك. يحرّر الوكيل المشروع، ويمكنك تولّي التحرير بنفسك في أي وقت. يتيح كل محرر إجراءاته للوكيل بصفتها أدوات، ليتمكن من ربط العقد ورسم الطبقات وقص المقاطع وتعديل اللقطات وتوليد أداء صوتي للحوار داخل المستندات نفسها التي تعمل عليها.

- **إنشاء سير عمل.** صِف خطوات الإنتاج؛ يختار الوكيل العقد ويربطها ويتحقق من المخطط، ثم يحفظ سير عمل يمكنك استخدامه وتعديله.
- **إنشاء تطبيقات.** اطلب واجهة مخصصة؛ يخطط الوكيل سير العمل، ويضع عناصر الواجهة، ويختبر التفاعلات. يقيّم نموذج تحكيم النتيجة، ولا يُسلّم التطبيق إلا بعد اجتياز التقييم.
- **الإصلاح أثناء التشغيل.** يمكن للوكيل التدخل عند الفشل واختيار إعادة المحاولة أو الإصلاح أو التجاوز أو الإيقاف ضمن الميزانية التي تحددها.
- **استخدام وكيلك الخاص.** تتوفر أدوات Studio عبر [MCP](#mcp)، لكي تتمكن أدوات مثل Claude Desktop وClaude Code وCodex من تشغيله.

داخليًا، يحوّل المخطط الهدف إلى رسم بياني موجّه بلا دورات (DAG)، وتنفّذ المكونات خطواته بالتوازي. ويسجّل كل استدعاء لنموذج لغوي أثرًا عبر OpenTelemetry يتضمن عدد الرموز والتكلفة. راجع [دليل الوكلاء](https://docs.nodetool.ai/agents/) و[بنية نظام الوكلاء](docs/AGENTS.md).

## سير العمل القائم على العقد

<a href="marketing/public/hero-nodes.mp4"><img src="marketing/public/hero-nodes-poster.webp" alt="سير عمل يعالج خمس لقطات بعقد التكرار وتحويل النص إلى صورة والصورة إلى فيديو وتجميع المقاطع ودمجها في مونتاج واحد" width="640"></a>

احفظ خطوات العمل الناجحة لتشغيلها مجددًا، في حلقة جديدة أو عشرين نسخة من إعلان أو مشهد جديد للشخصية نفسها. يستند المشروع إلى مخطط من العقد. يمكنك استيراد سير عمل من ComfyUI، أو ربط العقد يدويًا، أو طلب إنشاء المخطط والتحقق منه من الوكيل قبل تشغيله بتكلفة.

اسحب العقد إلى مساحة العمل، واربط المنافذ ذات أنواع البيانات المحددة، وشاهد الناتج المباشر لكل خطوة. انقر نقرًا مزدوجًا على مساحة العمل للبحث عن عقدة، أو اسحب اتصالًا إلى مساحة فارغة لعرض العقد المتوافقة. يمنع المحرر الاتصالات غير المتوافقة، مثل توصيل صورة بحقل نصي. راجع [سير العمل القائم على العقد](https://nodetool.ai/node-based-workflows).

## الاشتراكات ومفاتيح API والنماذج

يعمل الوكيل في Studio باستخدام اشتراك ChatGPT أو Claude البالغ 20 دولارًا بدل الفوترة بحسب استهلاك API. يدعم اشتراكا ChatGPT وGemini توليد الصور، ويدعم Gemini توليد الفيديو أيضًا. تُحتسب هذه العمليات ضمن حدود الاشتراك نفسه.

| الاشتراك | المحادثة والوكيل | الصور | الفيديو |
| :--- | :---: | :---: | :---: |
| ChatGPT | نعم | نعم | لا |
| Claude | نعم | لا | لا |
| Gemini | نعم | نعم | نعم |

تعمل الاشتراكات في تطبيق Studio لسطح المكتب، وليس في النسخة السحابية. ويتطلب Gemini أيضًا تثبيت [إضافة NodeTool لمتصفح Chrome](https://docs.nodetool.ai/chrome-extension) في المتصفح الذي سجّلت الدخول إليه.

تعمل النماذج الأخرى باستخدام مفتاح المزوّد الخاص بك وبأسعاره المباشرة، أو محليًا على جهازك. تختلف متطلبات تشغيل النماذج المحلية بحسب النموذج. يعمل [NodeTool Cloud](https://nodetool.ai/cloud)، المتاح حاليًا في نسخة أولية، باستخدام التخزين السحابي ومزوّدي النماذج السحابية. يوضح [دليل النماذج والمزوّدين](docs/models-and-providers.md) خيارات التشغيل.

<a id="first-run-in-studio"></a>
## البدء في Studio

1. نزّل [أحدث إصدار](https://github.com/nodetool-ai/nodetool/releases/latest) لنظام التشغيل الخاص بك وثبّته. راجع [دليل التثبيت بالعربية](docs/installation.ar.md) لمعرفة المتطلبات والخطوات لكل نظام.
2. اربط مزوّدي الذكاء الاصطناعي من **الإعدادات ← النماذج ومزوّدو الخدمات** لتفعيل الوكلاء وتوليد الوسائط.
3. أنشئ مشروعًا جديدًا وابدأ بوصف فكرتك.

## واجهة المستخدم العربية

افتح **الإعدادات ← عام ← المظهر ← اللغة** واختر **العربية**. إذا كانت الواجهة بالإنجليزية، اتبع المسار `Settings → General → Appearance → Language`.

![اختيار العربية في إعدادات المظهر في NodeTool](.github/assets/arabic-settings.png)

يحفظ التطبيق اختيارك، ويتبع اتجاه الكتابة من اليمين إلى اليسار. يخضع القاموس العربي لمراجعة مستمرة لتحسين المصطلحات والصياغة، وتبقى بعض المصطلحات التقنية بالإنجليزية. إذا وجدت ترجمة غير دقيقة، يمكنك [الإبلاغ عنها](https://github.com/nodetool-ai/nodetool/issues) مع ذكر الشاشة والنص المقترح.

## المحررات

تجمع مساحة المشروع محررات القصة المصورة والسيناريو والخط الزمني والرسم والمشاهد ثلاثية الأبعاد والألعاب ومخطط العقد. يمكنك الانتقال بينها لإكمال العمل، ويستطيع الوكيل العمل داخلها جميعًا.

### القصة المصورة

<img src="marketing/public/surface-storyboard-poster.webp" alt="محرر القصة المصورة في NodeTool" width="640">

صِف فكرة الفيلم وأسلوبه وعدد لقطاته. تحصل على سيناريو يتضمن بطاقة لكل لقطة، بوصف الحدث والكاميرا والحركة والمدة، بالإضافة إلى ملخص الفكرة ودليل الأسلوب البصري والسرد والتوجيه الموسيقي.

- **عدّل لقطة واحدة دون إعادة المونتاج كله.** طلب مثل «اجعلها أكثر قتامة وأضف المطر» يشغّل تحويل الفيديو إلى فيديو على المقطع وحده ويعيد نسخة جديدة. أنت تقرر إن كانت ستحل محل النسخة السابقة.
- **ثبّت مظهر العناصر المرجعية.** تضيف الشخصيات والأماكن والأساليب البصرية وعناصر المشهد الوصف نفسه إلى كل وصف توليد يذكرها.
- **جمّع المونتاج.** تنقل اللقطات إلى الخط الزمني بنقرة واحدة مع السرد والموسيقى، ويظل كل مقطع مرتبطًا بلقطته.

يعمل الوكيل على القصة المصورة نفسها سواء كان المحرر مفتوحًا أم لا. [دليل الوكيل الإبداعي](https://docs.nodetool.ai/creative-agent).

### السيناريو والصوت

<img src="marketing/public/surface-script-poster.webp" alt="محرر السيناريو في NodeTool: لوحة النص بجوار التسلسل الصوتي" width="640">

اكتب الحوار، وحدّد المزوّد والنموذج والصوت لكل شخصية، واستمع إلى قراءات بديلة. تحفظ كل قراءة نسخة مستقلة بتوقيت الكلمات، ويؤدي تعديل النص إلى الإشارة لضرورة تحديث تسجيله. تتجمّع النسخ المعتمدة في تسلسل، وتتحول التوقيتات إلى ترجمة نصية متزامنة. يمكنك طلب توليد الأصوات للأسطر التي لم تُسجَّل بعد وتجميع التسلسل من الوكيل.

### الخط الزمني

<img src="marketing/public/surface-timeline-poster.webp" alt="محرر الخط الزمني في NodeTool" width="640">

رتّب الفيديو والصوت وقصّهما ووزّعهما في مسارات متعددة بدقة الإطار والمسارات الصوتية. أضف وسائطك أو اربط سير عمل بمقطع وولّد الوسائط في مكانها. صدّر النتيجة بصيغة MP4. يستطيع الوكيل تعديل المستند نفسه عندما تطلب منه تحسين إيقاع المقدمة. [دليل محرر الفيديو](https://docs.nodetool.ai/video-editor).

### الرسم

<img src="marketing/public/screen_sketch_editor.webp" alt="محرر الرسم في NodeTool" width="640">

أنشئ تكوينًا من طبقات بأوضاع مزج وأقنعة، واربط طبقة بنموذج أو سير عمل لتوليد الصور أثناء الرسم. إذا تغيّر وصف التوليد أو أحد المدخلات السابقة، تشير الطبقة إلى أنها تحتاج إلى تحديث. يستقبل بقية سير العمل الصورة المدمجة والقناع وكل طبقة على حدة. [دليل محرر الرسم](https://docs.nodetool.ai/sketch-editor).

### المشاهد ثلاثية الأبعاد

<img src="marketing/public/surface-3d-poster.webp" alt="محرر المشاهد ثلاثية الأبعاد في NodeTool" width="640">

ضع الأشكال الأساسية والإضاءة في المشهد يدويًا أو بواسطة الوكيل، ثم التقط منظورًا ليكون مرجعًا للعمق أو التكوين البصري في نموذج توليد الصور أو الفيديو. يمكن بناء المشهد وإخراجه دون فتح المحرر، لإعادة إنتاج المنظور نفسه. [دليل محرر المشاهد ثلاثية الأبعاد](https://docs.nodetool.ai/3d-editor).

### الألعاب

<img src="marketing/public/surface-game-poster.webp" alt="محرر الألعاب في NodeTool" width="640">

أنشئ لعبة ثنائية أو ثلاثية الأبعاد واختبرها داخل مساحة العمل. ضع الكائنات وأضف سلوكيات أو شيفرة JavaScript واربط الشخصيات الرسومية والأصوات والنماذج المولّدة بمواضعها. اطلب من الوكيل إضافة خصم جديد أو جعل المستوى أكثر قتامة ليحرّر المسودة نفسها. انشر نسخة ثم صدّرها كمشغّل ويب مستقل يعمل دون NodeTool. [دليل محرر الألعاب](https://docs.nodetool.ai/game-editor).

## أمثلة للخط الزمني

كل فيلم أدناه مستند خط زمني مرفق مع NodeTool ومُصدَّر إلى MP4. اختر الملصق لمشاهدة الفيلم، أو افتح المثال في التطبيق لتحرير المقاطع والمسارات والمؤثرات.

<table>
<tr>
<td valign="top" width="50%">
<a href="marketing/public/timelines/serein/film.mp4"><img src="marketing/public/timelines/serein/poster.webp" alt="Serein، بريد وارد يرتّب نفسه" width="360"></a><br>
<b>Serein، بريد وارد يرتّب نفسه</b><br>
فيلم إطلاق منتج مدته 26 ثانية، مبني من مقاطع مشاهد قابلة للتحرير ونصوص وحركة ومؤثرات. <a href="marketing/public/timelines/serein/film.mp4">شاهد الفيلم</a> أو <a href="marketing/public/timelines/serein/timeline.webp">تكوين الخط الزمني</a>.
</td>
<td valign="top" width="50%">
<a href="marketing/public/timelines/kite/film.mp4"><img src="marketing/public/timelines/kite/poster.webp" alt="Kite، ادخار آلي" width="360"></a><br>
<b>Kite، ادخار آلي</b><br>
إعلان تطبيق مدته 15 ثانية، يعتمد كليًا على الموشن جرافيك: نصوص حركية ومخطط يُرسم تدريجيًا وحلقة هدف تتعبأ وظهور الشعار. <a href="marketing/public/timelines/kite/film.mp4">شاهد الفيلم</a> أو <a href="marketing/public/timelines/kite/timeline.webp">تكوين الخط الزمني</a>.
</td>
</tr>
<tr>
<td valign="top" width="50%">
<a href="marketing/public/timelines/voltra/film.mp4"><img src="marketing/public/timelines/voltra/poster.webp" alt="Voltra، صامتة وعنيفة" width="360"></a><br>
<b>Voltra، صامتة وعنيفة</b><br>
إعلان إطلاق دراجة نارية مدته 23 ثانية على إيقاع 120 نبضة في الدقيقة، باستخدام صور ثابتة مولّدة وطبقات اختلاف المنظور وأقنعة ومؤشرات المواصفات. <a href="marketing/public/timelines/voltra/film.mp4">شاهد الفيلم</a> أو <a href="marketing/public/timelines/voltra/timeline.webp">تكوين الخط الزمني</a>.
</td>
<td valign="top" width="50%">
<a href="marketing/public/timelines/prism/film.mp4"><img src="marketing/public/timelines/prism/poster.webp" alt="Prism، اركض بكل الألوان" width="360"></a><br>
<b>Prism، اركض بكل الألوان</b><br>
إعلان حذاء جري مدته 18 ثانية على إيقاع 120 نبضة في الدقيقة، بصور ثابتة مفصولة عن الخلفية الخضراء في الخط الزمني وموشور يشتت الضوء. <a href="marketing/public/timelines/prism/film.mp4">شاهد الفيلم</a> أو <a href="marketing/public/timelines/prism/timeline.webp">تكوين الخط الزمني</a>.
</td>
</tr>
<tr>
<td valign="top" width="50%">
<a href="marketing/public/timelines/tidewater/film.mp4"><img src="marketing/public/timelines/tidewater/poster.webp" alt="Tidewater، جاز الصيف على الرصيف البحري" width="200"></a><br>
<b>Tidewater، جاز الصيف على الرصيف البحري</b><br>
ملصق بطباعة الريزوغراف بنسبة 4:5، يتحرك على مدى 16 ثانية بسرعة 12 إطارًا في الثانية مع موسيقى سوينغ. <a href="marketing/public/timelines/tidewater/film.mp4">شاهد الفيلم</a> أو <a href="marketing/public/timelines/tidewater/timeline.webp">تكوين الخط الزمني</a>.
</td>
<td valign="top" width="50%">
<a href="marketing/public/timelines/cadence/film.mp4"><img src="marketing/public/timelines/cadence/poster.webp" alt="Cadence، عام على عجلتين" width="140"></a><br>
<b>Cadence، عام على عجلتين</b><br>
قصة بيانات عمودية تستعرض عامًا كاملًا، بمسار يتحرك على الخريطة وبطاقات إحصائية ومخططات متحركة. <a href="marketing/public/timelines/cadence/film.mp4">شاهد الفيلم</a> أو <a href="marketing/public/timelines/cadence/timeline.webp">تكوين الخط الزمني</a>.
</td>
</tr>
</table>

يضم [معرض الأعمال](https://nodetool.ai/showcase) و[معرض القوالب](https://nodetool.ai/templates) مسارات العمل التي تتكون منها هذه الأفلام.

## مقارنة NodeTool بالبدائل

تعمل معظم تطبيقات الفيديو بالذكاء الاصطناعي حصريًا على خوادمها، وتحدد لك النماذج التي يمكنك استخدامها، وتبيعك رصيدًا لكل محاولة، وتسلّمك فيديو مُصدَّرًا بينما يبقى المشروع لديها. يترك NodeTool هذه الاختيارات والمشروع في يدك. تقارن هذه القائمة فئة من التطبيقات، لا منتجًا بعينه.

| | NodeTool | تطبيقات الفيديو المستضافة |
| :--- | :--- | :--- |
| **النماذج** | المزوّدون الرئيسيون، بمفاتيحك الخاصة | النماذج التي تختارها الخدمة |
| **عند إصدار نموذج أفضل** | أضفه يوم صدوره | انتظر حتى تضيفه الخدمة |
| **التكلفة** | سعر المزوّد نفسه من خلال حسابك | رصيد تشتريه من الخدمة بأسعارها |
| **ما تحتفظ به** | القصة المصورة والمقاطع المولّدة والفيديو المحرّر كمشروع قابل لإعادة الفتح | فيديو مُصدَّر، بينما يبقى المشروع لدى الخدمة |
| **الشيفرة المصدرية** | مفتوح المصدر، AGPL-3.0 | مغلق المصدر |
| **مكان التشغيل** | تطبيق سطح المكتب أو المتصفح (Cloud نسخة أولية) أو خادمك الخاص | خوادم الخدمة فقط |

للمقارنة مع أدوات العقد، راجع [ComfyUI](https://nodetool.ai/alternatives/comfyui) و[Figma Weave](https://nodetool.ai/alternatives/figma-weave).

## البنية والإمكانات

يمكن الوصول إلى جميع عمليات محررات الأفلام من مساحة العقد دون الحاجة إلى مشروع فيلم.

| الإمكانية | الاستخدام |
| :--- | :--- |
| **التطبيقات المصغرة** | حوّل سير العمل إلى واجهة تحوي المدخلات وزر التشغيل والنتيجة، وشاركها مع زميل لا يحتاج إلى رؤية مخطط العقد. |
| **أدوات التحرير كعقد** | الأقنعة والترميم والتوسيع وإعادة الإضاءة ورفع الدقة والطبقات والتركيب. |
| **أنواع الوسائط** | الصور والفيديو والصوت والنص في سير عمل واحد. |
| **مزوّدو النماذج** | OpenAI وAnthropic وGemini وFAL وKIE وReplicate وElevenLabs وHuggingFace، وعقد مولّدة لقوائم نماذج fal.ai وReplicate وKIE، وعقدة fal.ai لاستدعاء أي نقطة نهاية بمعرّفها. |
| **النماذج مفتوحة الأوزان** | Ollama وMLX على Apple Silicon ونماذج GGUF على جهازك. |
| **البحث في المستندات** | فهرسة الملفات والاستعلام عنها باستخدام قاعدة البيانات المتجهية المدمجة. |
| **شيفرات JavaScript** | مستندات بإصدارات ومنافذ معرّفة وحالات اختبار محفوظة وبيئة QuickJS معزولة. |
| **خادم MCP** | إتاحة الأدوات لـ Claude Desktop وClaude Code وCodex أو أي وكيل يدعم MCP. |
| **العقد المخصصة** | توسيع NodeTool باستخدام TypeScript أو Python. |
| **النشر والتوسّع** | [استضافة ذاتية عبر Docker](docs/self-hosted-deployment.md) مع [النسخ الاحتياطي والتراجع](docs/upgrading.md#self-hosted-docker)، واستئجار عمال GPU عبر RunPod أو Vast. |

## الوثائق

- **[دليل التثبيت بالعربية](docs/installation.ar.md)** — تثبيت التطبيق على Windows وmacOS وLinux.
- **[التثبيت المتقدم والاستضافة الذاتية بالعربية](docs/advanced-install.ar.md)** — CLI وDocker والتثبيت من المصدر ومتطلبات GPU.
- **[البدء](https://docs.nodetool.ai/getting-started)** — إنشاء أول سير عمل.
- **[الوكلاء](https://docs.nodetool.ai/agents/)** — إنشاء مسارات العمل وتشغيلها وإصلاحها.
- **[التطبيقات المصغرة](https://docs.nodetool.ai/mini-apps)** — تحويل سير العمل إلى واجهة.
- **[منشئ التطبيقات](https://docs.nodetool.ai/app-builder)** — وضع عناصر الواجهة وربطها بسير العمل ونشرها.
- **[الوكيل الإبداعي](https://docs.nodetool.ai/creative-agent)** — تخطيط الفيلم والتحكم في تكلفة التوليد وتجميع المونتاج.
- **[بيئة JavaScript المعزولة](https://docs.nodetool.ai/javascript-sandbox)** — ما يمكن للشيفرات وعقد Code الوصول إليه.
- **[محرر الفيديو](https://docs.nodetool.ai/video-editor)** — ترتيب المقاطع وتوليدها على الخط الزمني.
- **[محرر الرسم](https://docs.nodetool.ai/sketch-editor)** — الرسم والأقنعة والتوليد على مساحة متعددة الطبقات.
- **[محرر المشاهد ثلاثية الأبعاد](https://docs.nodetool.ai/3d-editor)** — الأجسام والإضاءة والكاميرات في مشهد glTF.
- **[محرر الألعاب](https://docs.nodetool.ai/game-editor)** — إنشاء الألعاب واختبارها وتصديرها.
- **[محرر المستندات](https://docs.nodetool.ai/document-editor)** — كتابة الموجزات بـ Markdown مع لقطات مضمّنة وتعديلات الوكيل ونسخ محفوظة.
- **[حزم العقد](https://docs.nodetool.ai/packs)** — العقد والتكاملات المتاحة.
- **[العقد المخصصة](https://docs.nodetool.ai/developer/custom-nodes-guide)** — توسيع NodeTool.
- **[أدلة المزوّدين](https://docs.nodetool.ai/developer/providers/)** — إضافة نماذج وعقد جديدة للمزوّدين.
- **[النشر](https://docs.nodetool.ai/deployment)** — مشاركة العمل.
- **[مرجع API](https://docs.nodetool.ai/api)** — الوصول البرمجي.

<a id="mcp"></a>
## MCP

يمنح NodeTool وكيل البرمجة الذي تستخدمه بيئة إبداعية تضم الأدوات والمحررات والنماذج والمفاتيح وسجلًا لكل خطوة. يستطيع الوكيل إنشاء سير عمل وتشغيله وقراءة سجل الخطوة الفاشلة وحفظ الإصلاح كنسخة جديدة، أو العمل مباشرة في القصة المصورة والخط الزمني وبقية المحررات. راجع [nodetool.ai/agents](https://nodetool.ai/agents).

استخدم NodeTool من Claude Code أو Codex أو OpenCode. يسجّل الأمر التالي الخادم لدى كل عميل متوافق يكتشفه، ولا يتطلب تطبيق سطح المكتب:

```bash
npx -y --package=@nodetool-ai/cli-mcp nodetool-mcp install
```

يشغّل الأمر الخادم مرة واحدة للتحقق منه ثم يكتب إعدادات كل عميل. أعد تشغيل العميل واطلب منه استخدام NodeTool. وللعملاء الآخرين، يطبع الأمر `nodetool-mcp config` قسم إعدادات `mcpServers`. راجع [NodeTool كخادم MCP](https://docs.nodetool.ai/mcp-server).

[![خادم NodeTool MCP](https://glama.ai/mcp/servers/nodetool-ai/nodetool/badges/score.svg)](https://glama.ai/mcp/servers/nodetool-ai/nodetool)

لاستخدام Claude Desktop، ابنِ حزمة MCP من المصدر بعد تثبيت الاعتماديات وبناء الحزم:

```bash
npm run build:mcpb
# writes dist/nodetool.mcpb
```

يستطيع خادم MCP التحكم في مسارات العمل ومحررات الإنتاج الإبداعي. راجع [دليل MCP للإنتاج](docs/mcp-production.md) و[بنية الوكلاء](docs/AGENTS.md).

<a id="first-run-from-source"></a>
## البدء من المصدر

يستخدم هذا المثال الحتمي قالب [`hello_input_output_cli.json`](examples/workflows/hello_input_output_cli.json) المتوفر في المستودع. لا يستدعي أي نموذج، لذلك لا يحتاج إلى مفتاح API:

```bash
git clone https://github.com/nodetool-ai/nodetool.git
cd nodetool
nvm use                         # Requires nvm, reads the version from .nvmrc
npm install
npm run build:packages
npm run workflow -- ./examples/workflows/hello_input_output_cli.json \
  --input text='hello from NodeTool'
```

تتصل عقدة الإدخال `text` بعقدة إخراج `Reroute`. يتضمن ملخص JSON الناتج عن الأمر العبارة `hello from NodeTool` ضمن المخرجات. راجع [أمثلة اختبار CLI](examples/workflows/README.md) والنتائج المتوقعة. توجد قوالب الإنتاج الإبداعي والتطبيقات المصغرة والقصص المصورة والخطوط الزمنية والوصفات المرفقة مع Studio في [`packages/base-nodes/nodetool/examples/`](packages/base-nodes/nodetool/examples/)، ويمكن تصفحها في [معرض القوالب](https://nodetool.ai/templates).

لتشغيل وكيل أو سير عمل يستخدم نموذجًا، اضبط المزوّد أولًا. مثال OpenAI المتوفر في المستودع:

```bash
export OPENAI_API_KEY='your-key'
npm run workflow -- ./examples/workflows/agent_openai_basic_cli.json \
  --input prompt='Write one sentence about workflow testing.'
```

يستدعي هذا المثال GPT-4o لدى مزوّد مدفوع؛ يعتمد الوصول والفوترة على حسابك. راجع [النماذج والمزوّدين](docs/models-and-providers.md) و[أدلة المزوّدين](https://docs.nodetool.ai/developer/providers/) للخيارات الأخرى وإعداد النماذج المحلية. لا تضف مفتاح API إلى ملف محفوظ في Git.

## واجهة سطر الأوامر (CLI)

ثبّت CLI باستخدام `npm install -g @nodetool-ai/cli` مع Node.js 22 أو أحدث. يشرح [دليل حزمة CLI](packages/cli/README.md) تشغيل مسارات العمل بالأمر المثبّت.

لتشغيل API، نفّذ `nodetool serve` في طرفية منفصلة. تقبل الأوامر التي تدعم التشغيل عن بُعد الخيار `--api-url` أو متغير البيئة `NODETOOL_API_URL`. لاستخدام المحادثة التفاعلية مع الوكيل، اربط مزوّدًا أولًا وفق [دليل حزمة CLI](packages/cli/README.md) ثم نفّذ `nodetool-chat`.

راجع [مرجع CLI](https://docs.nodetool.ai/cli.html) و[دليل الحزمة](packages/cli/README.md). ويمكن تجربة الأمر دون تثبيت دائم باستخدام `npx --package=@nodetool-ai/cli nodetool --help`.

## بيئة التطوير

بعد [البدء من المصدر](#first-run-from-source)، شغّل API وواجهة الويب من المستودع المجهّز:

```bash
npm run dev
```

عند أول تشغيل لـ `npm run dev` أو `npm start` في نسخة جديدة من المستودع، تُثبَّت الاعتماديات ويُعاد بناء `better-sqlite3` وتُبنى حزم الخادم ويُنشأ ملف `.env`. لتشغيل API وحده، استخدم `npm start`. لفحص البيئة دون تعديلها، استخدم `npm run doctor`. لا يشغّل أي من هذه الأوامر تطبيق Electron لسطح المكتب.

شغّل واجهة سطح المكتب في طرفية منفصلة باستخدام `npm run electron`. إصدار Node.js محدد في [`.nvmrc`](.nvmrc). استخدام Python 3.11 أو أحدث اختياري لعقد Python. راجع [دليل التثبيت المتقدم بالعربية](docs/advanced-install.ar.md#python-nodes-without-the-desktop-app). للبيئات المقيّدة أو عند غياب WebGPU، راجع [بيئة التطوير](docs/dev-environment.md).

## الاختبارات

بعد تعديل الشيفرة، شغّل الفحوص الأربعة التالية من جذر المستودع وفق تعليمات [`AGENTS.md`](AGENTS.md):

```bash
npm run test:affected
npm run typecheck
npm run lint
npm run dev:nodetool -- harness gate --base origin/main
```

يتوفر دليل اختبار الويب في [`web/TESTING.md`](web/TESTING.md). الفحص الشامل للمستودع هو `npm run check`.

## هيكل المشروع

| المسار | الوظيفة |
| --- | --- |
| [`packages/`](packages/) | بيئة TypeScript ونواة سير العمل والوكلاء والمزوّدون والعقد |
| [`web/`](web/) | واجهة React للويب |
| [`electron/`](electron/) | واجهة Studio لسطح المكتب |
| [`mobile/`](mobile/) | تطبيق React Native |
| [`docs/`](docs/) | الوثائق وأدلة التطوير |
| [`packages/base-nodes/nodetool/examples/`](packages/base-nodes/nodetool/examples/) | قوالب مسارات العمل والتطبيقات المصغرة والقصص المصورة والخطوط الزمنية والوصفات المرفقة |
| [`examples/workflows/`](examples/workflows/) | أمثلة الاختبار الأولي لـ CLI |

<a id="contributing"></a>
## المساهمة

اقرأ [`AGENTS.md`](AGENTS.md) و[معايير التطوير](docs/DEVELOPMENT_STANDARDS.md)، ثم افتح قضية (Issue) للتعديلات الكبيرة. نرحب بطلبات الدمج التي تصلح الأخطاء أو تضيف العقد والمزوّدين ومسارات العمل أو تحسّن الوثائق. شغّل الفحوص ذات الصلة قبل فتح طلب الدمج وأرفق نتائجها. يمكنك أيضًا تقديم ملاحظاتك على التعريب في [GitHub Issues](https://github.com/nodetool-ai/nodetool/issues).

## الترخيص والمجتمع

يتوفر NodeTool بموجب ترخيص [AGPL-3.0](LICENSE.txt).

[GitHub](https://github.com/nodetool-ai/nodetool) · [Discord](https://discord.gg/WmQTWZRcYE) · [الموقع الرسمي](https://nodetool.ai)
