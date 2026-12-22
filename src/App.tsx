import ArticlesPage from "@/pages/ArticlesPage";
import InteractivePracticePage from "@/pages/InteractivePracticePage";
import { Navigate, Route, Routes } from "react-router-dom";
import YandexMetrikaHits from "@/components/analytics/YandexMetrikaHits";
import BoyusPrositPage from "@/pages/BoyusPrositPage";
import ConsentPage from "@/pages/ConsentPage";
import HomePage from "@/pages/HomePage";
import KogdaGovoryatNetPage from "@/pages/KogdaGovoryatNetPage";
import LibraryArticlePage from "@/pages/LibraryArticlePage";
import PochemuYaUchityvayuChuzhieZhelaniyaPage from "@/pages/PochemuYaUchityvayuChuzhieZhelaniyaPage";
import PochemuYaZhduOtMuzhaPage from "@/pages/PochemuYaZhduOtMuzhaPage";
import PosleOtkazaHochuIscheznutPage from "@/pages/PosleOtkazaHochuIscheznutPage";
import PrivacyPage from "@/pages/PrivacyPage";
import StrahOtkazaIUgozhdeniePage from "@/pages/StrahOtkazaIUgozhdeniePage";
import StrahOtverzheniyaPage from "@/pages/StrahOtverzheniyaPage";

export default function App() {
  return (
    <>
      <YandexMetrikaHits />
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/articles" element={<ArticlesPage />} />
        <Route path="/biblioteka" element={<Navigate to="/articles/" replace />} />
        <Route path="/strah-otverzheniya" element={<StrahOtverzheniyaPage />} />
        <Route path="/boyus-prosit" element={<BoyusPrositPage />} />
        <Route path="/strah-otkaza-i-ugozhdenie" element={<StrahOtkazaIUgozhdeniePage />} />
        <Route path="/posle-otkaza-hochu-ischeznut" element={<PosleOtkazaHochuIscheznutPage />} />
        <Route
          path="/pochemu-ya-uchityvayu-chuzhie-zhelaniya"
          element={<PochemuYaUchityvayuChuzhieZhelaniyaPage />}
        />
        <Route path="/pochemu-ya-zhdu-ot-muzha" element={<PochemuYaZhduOtMuzhaPage />} />
        <Route path="/praktika-ne-otkazyvatsya-ot-sebya" element={<InteractivePracticePage />} />
        <Route path="/kogda-govoryat-net" element={<KogdaGovoryatNetPage />} />
        <Route path="/legal/privacy" element={<PrivacyPage />} />
        <Route path="/legal/consent" element={<ConsentPage />} />
        <Route path="/:slug" element={<LibraryArticlePage />} />
      </Routes>
    </>
  );
}
