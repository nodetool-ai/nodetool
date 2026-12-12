plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val requestedAbis = (project.findProperty("nodetool.abiFilters") as? String ?: "arm64-v8a")
    .split(",")
    .map { it.trim() }
    .filter { it.isNotEmpty() }

val optionalDepsRoot = (project.findProperty("nodetool.depsRoot") as? String)?.trim().orEmpty()
val optionalDocumentPath = (project.findProperty("nodetool.gameDocument") as? String)?.trim().orEmpty()

val generatedAssetsDir = layout.buildDirectory.dir("generated/nodetoolAssets")

val stageBundledGameDocument by tasks.registering(Sync::class) {
    val defaultFixture = rootProject.projectDir.resolve("../benchmarks/multiplayer-playground.json")
    val explicitDoc = optionalDocumentPath.isNotEmpty()
    val sourceDoc = if (explicitDoc) file(optionalDocumentPath) else defaultFixture
    inputs.property("explicitDocument", explicitDoc)
    inputs.property("sourceDocumentPath", sourceDoc.absolutePath)
    inputs.property("sourceDocumentExists", sourceDoc.isFile)
    outputs.upToDateWhen { !(explicitDoc && !sourceDoc.isFile) }
    into(generatedAssetsDir)
    if (sourceDoc.isFile) {
        from(sourceDoc) {
            rename { "game.json" }
        }
    }
    doFirst {
        if (explicitDoc && !sourceDoc.isFile) {
            throw GradleException(
                "Configured nodetool.gameDocument does not exist or is not a regular file: ${sourceDoc.absolutePath}"
            )
        }
    }
}

android {
    namespace = "ai.nodetool.game"
    compileSdk = 35

    defaultConfig {
        applicationId = "ai.nodetool.game.player"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"

        ndk {
            abiFilters.clear()
            abiFilters.addAll(requestedAbis)
        }

        externalNativeBuild {
            cmake {
                cppFlags("-std=c++20", "-fexceptions", "-frtti")
                val cmakeArgs = mutableListOf(
                    "-DANDROID_STL=c++_shared",
                    "-DGAME_LUAU_CODEGEN=OFF",
                    "-DBUILD_TESTING=OFF",
                    "-DGAME_BUILD_DEPENDENCY_PROBES=OFF",
                    "-DGAME_ANDROID_HOST_TESTS=OFF"
                )
                if (optionalDepsRoot.isNotEmpty()) {
                    val depsDir = file(optionalDepsRoot)
                    if (depsDir.resolve("jolt-src").isDirectory) {
                        cmakeArgs.add("-DFETCHCONTENT_SOURCE_DIR_JOLT=${depsDir.resolve("jolt-src").absolutePath}")
                    }
                    if (depsDir.resolve("luau-src").isDirectory) {
                        cmakeArgs.add("-DFETCHCONTENT_SOURCE_DIR_LUAU=${depsDir.resolve("luau-src").absolutePath}")
                    }
                    if (depsDir.resolve("json-src").isDirectory) {
                        cmakeArgs.add("-DFETCHCONTENT_SOURCE_DIR_JSON=${depsDir.resolve("json-src").absolutePath}")
                    }
                    if (depsDir.resolve("entt-src").isDirectory) {
                        cmakeArgs.add("-DFETCHCONTENT_SOURCE_DIR_ENTT=${depsDir.resolve("entt-src").absolutePath}")
                    }
                }
                arguments(*cmakeArgs.toTypedArray())
            }
        }
    }

    // Release signing credentials are never committed or embedded in project files.
    // CI or local release jobs supply them via environment variables when building a signed AAB.
    val releaseKeystorePath = System.getenv("NODETOOL_ANDROID_KEYSTORE_FILE")
    val releaseKeystorePassword = System.getenv("NODETOOL_ANDROID_KEYSTORE_PASSWORD")
    val releaseKeyAlias = System.getenv("NODETOOL_ANDROID_KEY_ALIAS")
    val releaseKeyPassword = System.getenv("NODETOOL_ANDROID_KEY_PASSWORD")
    val hasReleaseSigning = !releaseKeystorePath.isNullOrBlank() &&
        !releaseKeystorePassword.isNullOrBlank() &&
        !releaseKeyAlias.isNullOrBlank() &&
        !releaseKeyPassword.isNullOrBlank()

    signingConfigs {
        if (hasReleaseSigning) {
            create("releaseEnv") {
                storeFile = file(releaseKeystorePath!!)
                storePassword = releaseKeystorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            isDebuggable = true
            isJniDebuggable = true
        }
        release {
            isMinifyEnabled = false
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("releaseEnv")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    sourceSets {
        getByName("main") {
            assets.srcDir(generatedAssetsDir)
        }
    }

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    packaging {
        jniLibs {
            useLegacyPackaging = false
        }
    }

    bundle {
        abi {
            enableSplit = true
        }
    }
}

tasks.named("preBuild") {
    dependsOn(stageBundledGameDocument)
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
}
