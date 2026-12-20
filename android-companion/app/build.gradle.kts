plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.aether.companion"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.aether.companion"
        minSdk = 26
        targetSdk = 34
        versionCode = 1
        versionName = "2.0.0"
    }

    signingConfigs {
        create("release") {
            val ksPath = System.getenv("AETHER_KEYSTORE")
                ?: "${System.getProperty("user.home")}/.aether-mirror/aether-companion-release.jks"
            val ksFile = file(ksPath)
            if (ksFile.exists()) {
                storeFile = ksFile
                storePassword = System.getenv("AETHER_KEYSTORE_PASS") ?: "aether-mirror-release"
                keyAlias = System.getenv("AETHER_KEY_ALIAS") ?: "aether"
                keyPassword = System.getenv("AETHER_KEY_PASS") ?: "aether-mirror-release"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            val ks = signingConfigs.getByName("release")
            if (ks.storeFile != null) signingConfig = ks
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
}
