---
layout: page
title: "التثبيت المتقدم والاستضافة الذاتية"
description: "تثبيت NodeTool باستخدام npm وDocker أو من المصدر، وإعداد Python وGPU والمفاتيح."
lang: ar
---

[English](advanced-install.md) · العربية

يجهّز تطبيق سطح المكتب جميع المكونات الموضحة هنا تلقائيًا. استخدم هذا الدليل إذا كنت تشغّل NodeTool من سطر الأوامر أو داخل Docker أو من المصدر، أو إذا لم تتمكن عقد Python من استخدام بطاقتك الرسومية. لتثبيت تطبيق سطح المكتب، راجع [دليل التثبيت بالعربية](installation.ar.md).

> **مكان التشغيل:** محليًا أو على خادم تتحكم فيه. **المتطلبات:** Node.js 22 أو أحدث لواجهة سطر الأوامر، والإصدار المحدد في `.nvmrc` للتشغيل من المصدر، وDocker للحاويات، وPython 3.11 أو أحدث لعقد Python.
{: .callout-note}

## طرق التثبيت الأخرى

**سطر الأوامر فقط.** ثبّت أمر `nodetool` باستخدام npm (Node.js 22 أو أحدث):

```bash
npm install -g @nodetool-ai/cli
nodetool serve   # API on 127.0.0.1:7777; use --host and --port to change
```

يشغّل هذا التثبيت جميع عقد TypeScript. لعقد Python، راجع [التثبيت دون تطبيق سطح المكتب](#python-nodes-without-the-desktop-app) و[مرجع CLI](cli.md).

**Docker.** شغّل الخادم على جهازك أو خادم بعيد:

```bash
cp .env.example .env
docker compose up -d
```

راجع [الاستضافة الذاتية](self-hosted-deployment.md) و[دليل النشر](deployment.md).

**من المصدر.**

```bash
nvm use
npm install
npm run build:packages
npm run dev
```

يتطلب ذلك إصدار Node.js المحدد في `.nvmrc`. وتحتاج عقد Python إلى البيئة الموضحة في القسم التالي.

<span id="python-nodes-without-the-desktop-app"></span>
## عقد Python دون تطبيق سطح المكتب

عند استخدام CLI المثبّت عبر npm أو التشغيل من المصدر، تنشئ بيئة Python بنفسك. يشغّل الخادم الأمر `python -m nodetool.worker --stdio`، لذلك يجب تثبيت `nodetool-core` والحزم المطلوبة على مفسّر Python الذي يختاره الخادم.

على Linux وmacOS، ينفّذ [install.sh](https://github.com/nodetool-ai/nodetool/blob/main/install.sh) الخطوات من 1 إلى 3 أدناه. ينشئ بيئة Python 3.11 مع ffmpeg في `~/.local/share/nodetool/conda_env` ويثبّت `nodetool-core` والحزم التي تحددها بالخيار `--pack`، وهي `huggingface` أو `mlx`:

```bash
curl -fsSL https://raw.githubusercontent.com/nodetool-ai/nodetool/main/install.sh | bash -s -- -y --pack huggingface
```

يطبع البرنامج النصي أمر `nodetool serve` المطلوب. يعثر الخادم على هذه البيئة تلقائيًا على Linux. أما macOS فلا يبحث فيها، لذلك شغّل الخادم مع ضبط `NODETOOL_PYTHON` وفق ما يوضحه البرنامج النصي.

لإعداد البيئة يدويًا:

1. أنشئ بيئة باسم `nodetool` باستخدام Python 3.11 أو أحدث:

   ```bash
   conda create -n nodetool python=3.11 ffmpeg -c conda-forge
   conda activate nodetool
   ```

   يمكن أيضًا استخدام `python -m venv` وتثبيت `ffmpeg` بصورة مستقلة.

2. ثبّت إصدار PyTorch المناسب لجهازك قبل أي حزمة تحتاج إليه. على Linux وmacOS، يثبّت `pip install torch` إصدار CUDA 13.0 أو إصدار Apple Silicon. على Windows، أو لاستخدام ROCm أو إصدار CUDA آخر، استخدم أمر PyTorch 2.14 من [pytorch.org/get-started](https://pytorch.org/get-started/locally/). راجع [متطلبات GPU](#gpu-requirements) أولًا.

3. ثبّت `nodetool-core` والحزم من PyPI في أمر واحد لمعالجة الاعتماديات المشتركة معًا:

   ```bash
   pip install nodetool-core nodetool-huggingface   # add nodetool-mlx on Apple Silicon
   ```

   تحتاج عقد فيديو MLX أيضًا إلى محرك LTX غير المتاح على PyPI. يثبّته مدير الحزم مع `nodetool-mlx`. للتثبيت اليدوي، ثبّت المتطلبين `ltx-*-mlx` المحددين في مدخل MLX في `packages/protocol/src/python-packs.ts`.

4. شغّل الخادم بحيث يستطيع العثور على المفسّر:

   ```bash
   NODETOOL_PYTHON="$CONDA_PREFIX/bin/python" nodetool serve
   ```

   على Windows، يكون مسار `NODETOOL_PYTHON` هو `%CONDA_PREFIX%\python.exe`. وفي بيئة venv، استخدم `NODETOOL_PYTHON="$VIRTUAL_ENV/bin/python"` أو `%VIRTUAL_ENV%\Scripts\python.exe` على Windows. عند تفعيل بيئة conda المسماة `nodetool`، يعثر عليها الخادم دون متغير البيئة.

يبحث الخادم أولًا عن `NODETOOL_PYTHON`. في غيابه، يستخدم بيئة conda المفعّلة إذا كان اسمها `nodetool` أو `conda_env`، ثم بيئة تطبيق سطح المكتب وبيئات `nodetool` ضمن `miniconda3` أو `anaconda3`. يوضح [دليل الإعدادات](server-configuration.md#python-nodes) ترتيب البحث الكامل.

للتحقق من البيئة، نفّذ `python -c "import nodetool.worker"` داخلها. إذا لم يُعثر على مفسّر مناسب، يعرض سجل الخادم رسالة `Python not found — Python nodes will not be available`. وعند فشل تشغيل العامل، يذكر الخطأ مسار المفسّر الذي حاول استخدامه.

<span id="gpu-requirements"></span>
## متطلبات البطاقة الرسومية (GPU)

تعمل عقد Python على PyTorch 2.14. يعتمد إصدار PyTorch والبطاقات وبرامج التشغيل المدعومة على طريقة تثبيت عقد Python. تستند الصفوف الموسومة بـ *استنتاج* إلى دعم المنصات المنشور في PyTorch، ولم تُختبر على كل بطاقة.

**تطبيق سطح المكتب:** قبل تثبيت حزمة HuggingFace أو MLX، يكتشف التطبيق البطاقة الرسومية ويختار إصدار PyTorch المتوافق.

| الجهاز | الإصدار الذي يثبّته التطبيق |
| --- | --- |
| NVIDIA Turing (RTX 20xx وGTX 16xx) أو أحدث | CUDA 12.8، يتطلب برنامج تشغيل 570 أو أحدث |
| NVIDIA Maxwell وPascal (GTX 10xx) أو Volta | CUDA 12.6 (*استنتاج*) |
| NVIDIA Kepler أو أقدم | CPU، مع تسجيل أن البطاقة قديمة جدًا |
| AMD على Linux، RDNA 2 أو أحدث (RX 6000 وما بعدها) | ROCm 7.2 (*استنتاج*) |
| AMD على Linux، البطاقات الأقدم (Polaris وVega وRDNA 1) | CPU مع تحذير |
| AMD على Windows | CPU مع تحذير؛ يصل PyTorch إلى تلك البطاقات عبر DirectML الذي لا يوفّر إصدار 2.14. ويظل llama.cpp قادرًا على استخدام البطاقة عبر Vulkan |
| Intel Arc ورسوميات Intel المدمجة (Windows وLinux) | Intel XPU (*استنتاج*) |
| Apple Silicon بنظام macOS 14 أو أحدث | إصدار PyPI الذي يستخدم Metal (MPS) |
| Intel Mac أو Mac بنظام macOS 13 أو أقدم | لا يوجد؛ تُخفى حزمتا HuggingFace وMLX لأن PyTorch 2.14 وMLX لا يوفّران إصدارًا لهما |

إذا لم ينشر PyTorch إصدار 2.14 لمصدر حزم GPU المختار، يثبّت التطبيق إصدار CPU ويسجّل تحذيرًا. تعمل عقد Python حينها على المعالج. بعد تحديث برنامج التشغيل، أعد تثبيت الحزمة لمحاولة استخدام GPU. يُعاد اكتشاف الجهاز عند كل تثبيت.

**install.sh:** على Linux يسمح [install.sh](#python-nodes-without-the-desktop-app) لأداة uv باختيار إصدار CUDA أو ROCm أو Intel XPU بحسب برنامج التشغيل المثبّت (`--torch-backend auto`). وعلى macOS يثبّت إصدار PyPI الذي يتطلب Apple Silicon وmacOS 14 أو أحدث.

**التثبيت اليدوي باستخدام `pip install torch`:** يستخدم إصدار PyPI على Linux إصدار CUDA 13.0 الذي يتطلب برنامج تشغيل 580 أو أحدث وبطاقة Turing أو أحدث. على GTX 10xx أو مع برنامج تشغيل أقدم، تفشل عقد Python بخطأ CUDA. ثبّت إصدار CUDA 12.6 أو 12.8 من [pytorch.org](https://pytorch.org/get-started/locally/) بدلًا منه، أو اضبط `NODETOOL_TORCH_DEVICE` على `cpu`. يوفّر PyPI إصدار CPU فقط على Windows، ولذلك يأتي إصدار GPU على Windows من pytorch.org.

**صورة حاوية العامل:** تثبّت صورة العامل إصدار CUDA 13.0 من PyPI، ولذلك يحتاج مضيف GPU إلى برنامج تشغيل NVIDIA 580 أو أحدث. راجع [نشر العمال](worker-deployment.md#worker-images).

لا يستخدم llama.cpp وOllama مكتبة PyTorch، فلا تنطبق هذه القيود عليهما. وعلى بطاقة لا يدعمها PyTorch، يمكنهما العمل على GPU.

لمعرفة ما يراه NodeTool على NVIDIA، نفّذ `nvidia-smi`، وهو الفحص نفسه الموجود ضمن **مساعدة ← معلومات النظام**، وقارن إصدار برنامج التشغيل بالجدول.

### اختيار جهاز تشغيل النموذج

لاختيار GPU التي تستخدمها عقد Python، اضبط **NODETOOL_TORCH_DEVICE** في الإعدادات على `cuda` أو `cuda:1` (بطاقة ثانية) أو `mps` أو `cpu`. عند تحديد جهاز غير متاح يسجّل الخادم تحذيرًا ويعود إلى الاختيار التلقائي. راجع [دليل الإعدادات](server-configuration.md#python-nodes).

## تخزين المفاتيح السرية

تُحفظ مفاتيح API التي تضيفها من **الإعدادات ← النماذج ومزوّدو الخدمات** مشفّرة بتقنية AES-256-GCM في قاعدة البيانات المحلية. يوجد مفتاح التشفير في مخزن مفاتيح نظام التشغيل (macOS Keychain أو Windows Credential Manager أو Linux Secret Service). يمكن تجاوز ذلك بواسطة متغير البيئة `SECRETS_MASTER_KEY` لتخزين المفاتيح في خادم أو حاوية دون مخزن مفاتيح.

من الطرفية، يقرأ أمر `nodetool` قيمة المفتاح من الإدخال القياسي. دون رمز مصادقة للخادم، يكتب إلى المخزن المحلي الذي يتطلب ضبط `SECRETS_MASTER_KEY`. أما مع `--token` أو `NODETOOL_API_TOKEN`، فيكتب إلى الخادم بدلًا منه.

```bash
printf %s "$OPENAI_API_KEY" | nodetool secrets set OPENAI_API_KEY
nodetool secrets list   # names only, never values
```

راجع [الإعدادات](configuration.md) و[مرجع CLI](cli.md).
