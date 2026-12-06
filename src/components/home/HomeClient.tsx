"use client";

import React, { useEffect, useLayoutEffect, useState, useRef } from "react";
import Image from "next/image";
import Link from "next/link";
import {
  ShieldCheck,
  CheckCircle2,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  ExternalLink,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/client";
import { formatPHP } from "@/lib/utils";
import type { User } from "@supabase/supabase-js";

interface LensScenario {
  id: "unbundling" | "statutory" | "rates";
  label: string;
  tag: string;
  citation: string;
  description: string;
  originalPrice: number;
  correctedPrice: number;
  savings: number;
  item: string;
  category: string;
}

const SCENARIOS: LensScenario[] = [
  {
    id: "unbundling",
    label: "Anti-Unbundling",
    tag: "Prohibited Separate Billing",
    citation: "PhilHealth Circular 2024-0037+",
    description:
      "Operating room instruments, basic packs, and routine surgical supplies are bundled directly into the Appendectomy case rate tariff. Facilities cannot charge separate out-of-pocket fees for these.",
    item: "Laparoscopic Trocar & Hand Instrument Pack",
    category: "Operating Room Supplies",
    originalPrice: 8500,
    correctedPrice: 0,
    savings: 8500,
  },
  {
    id: "statutory",
    label: "Senior & PWD Sequence",
    tag: "Mandatory Deduction Sequence",
    citation: "RA 9994 / RA 10754 · Advisory 2023-0036",
    description:
      "Statutory discounts must apply first: 12% VAT exemption, followed by 20% Senior/PWD relief, before deducting PhilHealth. Applying PhilHealth first reduces the patient's legal privilege.",
    item: "Injectable Ceftriaxone 1g IV Vial (x4)",
    category: "Prescription Pharmacy",
    originalPrice: 3950,
    correctedPrice: 1280,
    savings: 2670,
  },
  {
    id: "rates",
    label: "ACR v3 Tariff Expansion",
    tag: "Updated Benefit Cap",
    citation: "PhilHealth Circular 2024-0037+",
    description:
      "Circular 2024-0037 expanded the Appendectomy case rate to ₱46,800 (+50%). Hospitals using obsolete legacy thresholds under-credit patient statements by ₱22,800.",
    item: "Acute Appendectomy (RVS 44950) Patient Balance",
    category: "PhilHealth Case Package",
    originalPrice: 36000,
    correctedPrice: 13200,
    savings: 22800,
  },
];

const STATUTES = [
  {
    code: "RA 11223",
    title: "Universal Health Care Act",
    summary: "Guaranteed automatic PhilHealth enrollment and predictable case rate caps across accredited facilities.",
  },
  {
    code: "RA 9994",
    title: "Expanded Senior Citizens Act",
    summary: "Mandatory 20% discount and 12% VAT exemption computed prior to PhilHealth deductions.",
  },
  {
    code: "RA 10754",
    title: "Persons with Disability (PWD) Act",
    summary: "Equal 20% discount and VAT exemption privileges on medical supplies, rooms, and professional fees.",
  },
  {
    code: "Circ. 2024-0037+",
    title: "PhilHealth All-Case-Rates v3",
    summary: "Tariff increases up to 50% with strict anti-unbundling prohibitions on routine supplies.",
  },
  {
    code: "RA 11463",
    title: "Malasakit Centers Act",
    summary: "Consolidated financial vouchers from PhilHealth, PCSO, DSWD, and DOH for remaining balances.",
  },
];

const FAQS = [
  {
    q: "What is an Itemized Statement of Account (ISA)?",
    a: "An ISA is the complete, item-by-item breakdown of every medicine, medical supply, laboratory examination, room accommodation, and doctor fee charged during confinement. Under DOH regulations, every patient is legally entitled to request one prior to settlement.",
  },
  {
    q: "How does BillLens PH catch unbundled items?",
    a: "PhilHealth All-Case-Rates (ACR) packages bundle routine supplies and standard medicines into the fixed benefit tariff. We cross-check your extracted bill lines against official PhilHealth package inclusions to highlight prohibited separate charges.",
  },
  {
    q: "Can a patient claim both Senior Citizen and PWD discounts?",
    a: "Under Philippine law (RA 9994 & RA 10754), statutory discounts are mutually exclusive—they cannot be double-stacked. However, the patient is entitled to whichever privilege is most advantageous, applied in the correct sequence.",
  },
  {
    q: "What if the hospital billing desk disputes the brief?",
    a: "You can present the BillLens Negotiation Brief directly to the Billing Supervisor or the hospital's PhilHealth Desk. If discrepancies persist, copy-furnish the in-house Malasakit Center or Medical Social Services.",
  },
];

function ScrollReveal({
  children,
  className = "",
  delay = 0,
  direction = "up",
  minimal = false,
}: {
  children: React.ReactNode;
  className?: string;
  delay?: number;
  direction?: "up" | "left" | "right" | "none" | "minimal";
  minimal?: boolean;
}) {
  const [isVisible, setIsVisible] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    if (typeof IntersectionObserver === "undefined") {
      const raf = requestAnimationFrame(() => setIsVisible(true));
      return () => cancelAnimationFrame(raf);
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        // Re-triggers every time the user scrolls in and out of view
        setIsVisible(entry.isIntersecting);
      },
      {
        threshold: minimal || direction === "minimal" ? 0.01 : 0.08,
        rootMargin: minimal || direction === "minimal" ? "0px 0px 40px 0px" : "0px 0px -20px 0px",
      }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [minimal, direction]);

  const getTransform = () => {
    if (isVisible) return "translate-x-0 translate-y-0 opacity-100 blur-none";
    if (minimal || direction === "minimal") {
      // Minimal, subtle 4px shift with no blur for smooth, unobtrusive reveal
      return "translate-y-1 opacity-0";
    }
    switch (direction) {
      case "up":
        return "translate-y-8 opacity-0 blur-[4px]";
      case "left":
        return "-translate-x-8 opacity-0 blur-[4px]";
      case "right":
        return "translate-x-8 opacity-0 blur-[4px]";
      default:
        return "opacity-0 blur-[4px]";
    }
  };

  const isMinimalMode = minimal || direction === "minimal";

  return (
    <div
      ref={ref}
      style={{
        transitionDelay: isVisible ? `${delay}ms` : "0ms",
        transitionTimingFunction: isMinimalMode
          ? "cubic-bezier(0.16, 1, 0.3, 1)"
          : "cubic-bezier(0.22, 1, 0.36, 1)",
      }}
      className={`transition-all ${isMinimalMode ? "duration-500 ease-out" : "duration-700"} ${getTransform()} ${className}`}
    >
      {children}
    </div>
  );
}

/**
 * Scroll-reactive parallax vector backdrop for the editorial storytelling band.
 * Drives a single CSS custom property (`--scroll-p` in [-1, 1]) via rAF directly
 * on the wrapper element so all SVG layers animate on the GPU with zero React
 * re-renders and honor `prefers-reduced-motion`.
 */
function ScrollVectorBackdrop({ children }: { children: React.ReactNode }) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof window === "undefined") return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reducedMotion.matches) {
      el.style.setProperty("--scroll-p", "0");
      return;
    }

    let rafId = 0;

    const updateProgress = () => {
      rafId = 0;
      const rect = el.getBoundingClientRect();
      const vh = window.innerHeight || 1;
      const totalTravel = rect.height + vh;
      // Normalized progress from -1 (entering bottom) to +1 (leaving top)
      const raw = (vh - rect.top) / totalTravel;
      const clamped = Math.max(0, Math.min(1, raw));
      const centered = clamped * 2 - 1;
      el.style.setProperty("--scroll-p", centered.toFixed(4));
    };

    const scheduleUpdate = () => {
      if (!rafId) {
        rafId = window.requestAnimationFrame(updateProgress);
      }
    };

    updateProgress();
    window.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate, { passive: true });

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
    };
  }, []);

  return (
    <div
      ref={containerRef}
      style={{ "--scroll-p": "0" } as React.CSSProperties}
      className="relative overflow-x-clip"
    >
      {/* Vector Parallax Layer (GPU-accelerated transforms, non-interactive) */}
      <div
        aria-hidden="true"
        className="pointer-events-none select-none absolute inset-0 z-0 overflow-hidden"
      >
        {/* 1. Top-Left: Concentric Optical Lens Rings (BillLens motif) */}
        <svg
          viewBox="0 0 360 360"
          fill="none"
          className="absolute -left-24 top-8 w-64 sm:w-80 lg:w-96 text-[#2563EB] opacity-[0.11] will-change-transform"
          style={{
            transform:
              "translate3d(calc(var(--scroll-p) * 18px), calc(var(--scroll-p) * -75px), 0) rotate(calc(var(--scroll-p) * 28deg))",
          }}
        >
          <circle cx="180" cy="180" r="158" stroke="currentColor" strokeWidth="1.25" />
          <circle
            cx="180"
            cy="180"
            r="118"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeDasharray="6 8"
          />
          <circle cx="180" cy="180" r="74" stroke="currentColor" strokeWidth="1" />
          <path
            d="M180 12V38M180 322V348M12 180H38M322 180H348"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>

        {/* 2. Top-Right: Precision Medical Cross & Framing Grid */}
        <svg
          viewBox="0 0 280 280"
          fill="none"
          className="absolute -right-14 top-24 w-48 sm:w-64 lg:w-72 text-[#2563EB] opacity-[0.10] will-change-transform"
          style={{
            transform:
              "translate3d(calc(var(--scroll-p) * -22px), calc(var(--scroll-p) * 65px), 0) rotate(calc(var(--scroll-p) * -22deg))",
          }}
        >
          <rect
            x="116"
            y="36"
            width="48"
            height="208"
            rx="12"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <rect
            x="36"
            y="116"
            width="208"
            height="48"
            rx="12"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <circle cx="140" cy="140" r="126" stroke="#64748B" strokeWidth="1" strokeDasharray="3 9" />
        </svg>

        {/* 3. Mid-Left: Sweeping Calibration Arc (behind "Three steps to financial clarity") */}
        <svg
          viewBox="0 0 320 320"
          fill="none"
          className="absolute -left-20 top-[42%] w-56 sm:w-72 lg:w-80 text-[#0EA5E9] opacity-[0.12] will-change-transform"
          style={{
            transform:
              "translate3d(calc(var(--scroll-p) * 32px), calc(var(--scroll-p) * -55px), 0) rotate(calc(var(--scroll-p) * 18deg))",
          }}
        >
          <path
            d="M40 260C40 138.497 138.497 40 260 40"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path
            d="M84 260C84 162.798 162.798 84 260 84"
            stroke="#2563EB"
            strokeWidth="1.25"
            strokeDasharray="5 7"
          />
          <circle cx="260" cy="40" r="5" fill="currentColor" />
          <circle cx="40" cy="260" r="4" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="160" cy="160" r="3" fill="#2563EB" />
        </svg>

        {/* 4. Mid-Right: Nested Wireframe Audit Prism */}
        <svg
          viewBox="0 0 260 260"
          fill="none"
          className="absolute -right-12 top-[48%] w-44 sm:w-60 lg:w-68 text-[#10B981] opacity-[0.12] will-change-transform"
          style={{
            transform:
              "translate3d(calc(var(--scroll-p) * -26px), calc(var(--scroll-p) * -90px), 0) rotate(calc(var(--scroll-p) * -35deg))",
          }}
        >
          <polygon
            points="130,16 244,130 130,244 16,130"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <polygon
            points="130,54 206,130 130,206 54,130"
            stroke="#2563EB"
            strokeWidth="1.25"
            strokeDasharray="4 6"
          />
          <line x1="130" y1="16" x2="130" y2="244" stroke="currentColor" strokeWidth="0.9" opacity="0.6" />
          <line x1="16" y1="130" x2="244" y2="130" stroke="currentColor" strokeWidth="0.9" opacity="0.6" />
        </svg>

        {/* 5. Bottom-Right: Geometric Protection Shield Outline */}
        <svg
          viewBox="0 0 300 320"
          fill="none"
          className="absolute -right-16 bottom-6 w-52 sm:w-72 text-[#2563EB] opacity-[0.10] will-change-transform"
          style={{
            transform:
              "translate3d(calc(var(--scroll-p) * -18px), calc(var(--scroll-p) * 70px), 0) rotate(calc(var(--scroll-p) * 14deg))",
          }}
        >
          <path
            d="M150 22L262 66V154C262 224 214 274 150 298C86 274 38 224 38 154V66L150 22Z"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <path
            d="M150 56L230 88V152C230 204 195 242 150 260C105 242 70 204 70 152V88L150 56Z"
            stroke="#10B981"
            strokeWidth="1.25"
            strokeDasharray="5 7"
          />
        </svg>
      </div>

      {/* Foreground Editorial Content */}
      <div className="relative z-10 space-y-14 sm:space-y-24 lg:space-y-32">
        {children}
      </div>
    </div>
  );
}

function HeroContent({
  user,
  isZoomed = false,
  focalWordRef,
}: {
  user: User | null;
  isZoomed?: boolean;
  focalWordRef?: React.RefObject<HTMLSpanElement | null>;
}) {
  return (
    <div
      className={`w-full text-left ${isZoomed ? "pointer-events-none select-none" : ""}`}
    >
      {/* Monolithic Editorial Display Headline */}
      <h1 className="max-w-4xl text-[2.35rem] sm:text-5xl md:text-[3.85rem] lg:text-[4.65rem] font-extrabold tracking-[-0.04em] text-[#0F172A] leading-[1.03]">
        Your hospital bill,
        <br />
        audited to the{" "}
        <span
          ref={!isZoomed ? focalWordRef : undefined}
          className="relative inline-block text-[#0F172A]"
        >
          <span className="relative z-10">centavo.</span>
          <span
            aria-hidden="true"
            className="absolute left-0 right-0 bottom-[0.05em] h-[0.1em] bg-[#2563EB]/30"
          />
        </span>
      </h1>

      {/* Concise Lead Copy */}
      <p className="mt-6 sm:mt-8 text-base sm:text-lg text-slate-600 max-w-xl font-normal leading-relaxed">
        Check PhilHealth case rates, unbundled charges, and Senior or PWD
        discounts in one scan.
      </p>

      {/* Primary + Secondary CTAs matching the closing CTA buttons */}
      <div className="mt-7 sm:mt-9 flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3">
        <Link
          href="/scanner"
          className="w-full sm:w-auto"
          tabIndex={isZoomed ? -1 : undefined}
        >
          <Button
            size="md"
            className="w-full sm:w-auto px-6 sm:px-7 py-2.5 sm:py-3 bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-bold rounded-full text-xs sm:text-sm h-11 sm:h-12 shadow-soft gap-2"
          >
            <span>Scan Hospital Bill</span>
            <ArrowRight className="w-4 h-4 ml-0.5" />
          </Button>
        </Link>

        <Link
          href="/rates"
          className="w-full sm:w-auto"
          tabIndex={isZoomed ? -1 : undefined}
        >
          <Button
            variant="outline"
            size="md"
            className="w-full sm:w-auto px-5 sm:px-6 py-2.5 sm:py-3 bg-white text-slate-800 border-slate-300 hover:bg-slate-50 font-bold rounded-full text-xs sm:text-sm h-11 sm:h-12 shadow-2xs"
          >
            <span>Browse PhilHealth Rates</span>
          </Button>
        </Link>
      </div>

      {!user && (
        <p className="mt-4 text-xs text-slate-400">
          Free account required to save audits.
        </p>
      )}
    </div>
  );
}

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

let cachedDisplacementMapUrl: string | null = null;

function getConvexDisplacementMapUrl(): string | null {
  if (cachedDisplacementMapUrl) return cachedDisplacementMapUrl;
  if (typeof document === "undefined") return null;

  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const imgData = ctx.createImageData(size, size);
  const data = imgData.data;
  // Maximum theoretical value of |u * (1 - u^2)^1.15| on [-1, 1] is ~0.362887 at u ≈ 0.5505
  const maxUnitDisp = 0.362887;

  for (let y = 0; y < size; y++) {
    const v = (y + 0.5 - size / 2) / (size / 2); // -1 to 1
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5 - size / 2) / (size / 2); // -1 to 1
      const r2 = u * u + v * v;
      let normX = 0;
      let normY = 0;
      if (r2 < 1) {
        const falloff = Math.pow(1 - r2, 1.15);
        // Normalize to [-0.5, 0.5] so we utilize the entire 8-bit [1..255] dynamic range without stair-stepping
        normX = (-u * falloff) / (2 * maxUnitDisp);
        normY = (-v * falloff) / (2 * maxUnitDisp);
      }
      const idx = (y * size + x) * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round(128 + normX * 254)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(128 + normY * 254)));
      data[idx + 2] = 128;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);
  cachedDisplacementMapUrl = canvas.toDataURL("image/png");
  return cachedDisplacementMapUrl;
}

export function HomeClient({ initialUser = null }: { initialUser?: User | null }) {
  const [user, setUser] = useState<User | null>(initialUser);
  const [activeScenario, setActiveScenario] = useState<LensScenario["id"]>("unbundling");
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  const trackRef = useRef<HTMLDivElement>(null);
  const scenarioItemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [pillRect, setPillRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  // Automatic 5-second continuous loop across the 3 scenarios (resets cleanly on hover change)
  useEffect(() => {
    const interval = setInterval(() => {
      setActiveScenario((prev) => {
        const currentIndex = SCENARIOS.findIndex((s) => s.id === prev);
        const nextIndex = (currentIndex + 1) % SCENARIOS.length;
        return SCENARIOS[nextIndex].id;
      });
    }, 5000);
    return () => clearInterval(interval);
  }, [activeScenario]);

  // Measure active scenario tab for sliding underline & center it horizontally on mobile
  useEffect(() => {
    const updatePillRect = () => {
      const el = scenarioItemRefs.current[activeScenario];
      const track = trackRef.current;
      if (!el) return;
      setPillRect({
        left: el.offsetLeft,
        top: el.offsetTop,
        width: el.offsetWidth,
        height: el.offsetHeight,
      });
      if (track && track.scrollWidth > track.clientWidth) {
        const targetLeft = Math.max(
          0,
          el.offsetLeft - (track.clientWidth - el.offsetWidth) / 2
        );
        track.scrollTo({ left: targetLeft, behavior: "smooth" });
      }
    };

    updatePillRect();
    const rafId = requestAnimationFrame(updatePillRect);
    window.addEventListener("resize", updatePillRect);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", updatePillRect);
    };
  }, [activeScenario]);

  const heroSectionRef = useRef<HTMLElement>(null);
  const heroRef = useRef<HTMLDivElement>(null);
  const focalWordRef = useRef<HTMLSpanElement>(null);
  const lensApertureRef = useRef<HTMLDivElement>(null);
  const lensFrameRef = useRef<HTMLDivElement>(null);
  const lensDomeRef = useRef<HTMLDivElement>(null);
  const lensContentRef = useRef<HTMLDivElement>(null);
  const targetOffsetRef = useRef({ x: 0, y: 0 });
  const currentOffsetRef = useRef({ x: 0, y: 0 });
  const isHoveringHeroRef = useRef(false);
  const isLensTrackingEnabledRef = useRef(false);
  const [displacementMapUrl, setDisplacementMapUrl] = useState<string | null>(
    () => cachedDisplacementMapUrl
  );
  const [lensAnchorPos, setLensAnchorPos] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const [lensMetrics, setLensMetrics] = useState<{
    cx: number;
    cy: number;
    r: number;
    heroW: number;
    heroH: number;
  } | null>(null);
  const lensMetricsRef = useRef(lensMetrics);

  // Hide the right-side viewport scrollbar on the landing page and ensure lens cursor rules
  // apply immediately (even across Turbopack CSS HMR) while preserving normal scrolling.
  useIsomorphicLayoutEffect(() => {
    if (typeof document === "undefined") return;
    const html = document.documentElement;
    const body = document.body;
    html.classList.add("landing-no-scrollbar");
    body.classList.add("landing-no-scrollbar");

    const styleId = "billlens-landing-overrides";
    let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = styleId;
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = `
      html.landing-no-scrollbar,
      body.landing-no-scrollbar {
        -ms-overflow-style: none !important;
        scrollbar-width: none !important;
        overflow-x: clip !important;
      }
      html.landing-no-scrollbar::-webkit-scrollbar,
      body.landing-no-scrollbar::-webkit-scrollbar {
        display: none !important;
        width: 0 !important;
        height: 0 !important;
        background: transparent !important;
      }
      html.hero-lens-cursor-hidden,
      html.hero-lens-cursor-hidden *,
      body.hero-lens-cursor-hidden,
      body.hero-lens-cursor-hidden *,
      .hero-lens-cursor-hidden,
      .hero-lens-cursor-hidden * {
        cursor: none !important;
      }
    `;

    const clearLensCursor = () => {
      html.classList.remove("hero-lens-cursor-hidden");
      body.classList.remove("hero-lens-cursor-hidden");
      heroSectionRef.current?.classList.remove("hero-lens-cursor-hidden");
    };
    window.addEventListener("blur", clearLensCursor);

    return () => {
      window.removeEventListener("blur", clearLensCursor);
      clearLensCursor();
      html.classList.remove("landing-no-scrollbar");
      body.classList.remove("landing-no-scrollbar");
      document.getElementById(styleId)?.remove();
    };
  }, []);

  useEffect(() => {
    lensMetricsRef.current = lensMetrics;
  }, [lensMetrics]);

  // Generate & cache 2D spherical convex dome displacement map before first paint
  useIsomorphicLayoutEffect(() => {
    if (!displacementMapUrl) {
      const url = getConvexDisplacementMapUrl();
      if (url) setDisplacementMapUrl(url);
    }
  }, [displacementMapUrl]);

  // Track exact lens circle coordinates anchored to "centavo." inside the editorial hero
  useIsomorphicLayoutEffect(() => {
    const updateMetrics = () => {
      if (!heroRef.current || !lensApertureRef.current || !lensFrameRef.current)
        return;

      const heroRect = heroRef.current.getBoundingClientRect();
      const frameWidth = lensFrameRef.current.offsetWidth;
      const frameHeight = lensFrameRef.current.offsetHeight;

      // If hidden on mobile (< md), clear metrics so the zoom layer is unmounted
      if (frameWidth === 0 || frameHeight === 0) {
        setLensMetrics(null);
        return;
      }

      // Anchor the lens aperture cleanly over "centavo." with the handle resting in open whitespace
      // Aperture center inside the PNG frame sits at (26.8%, 37.1%)
      if (focalWordRef.current) {
        const wordRect = focalWordRef.current.getBoundingClientRect();
        const targetCx = wordRect.left - heroRect.left + wordRect.width * 0.6;
        const targetCy = wordRect.top - heroRect.top + wordRect.height * 0.2;
        const anchorLeft = targetCx - frameWidth * 0.268;
        const anchorTop = targetCy - frameHeight * 0.371;

        lensFrameRef.current.style.left = `${anchorLeft.toFixed(1)}px`;
        lensFrameRef.current.style.top = `${anchorTop.toFixed(1)}px`;
        setLensAnchorPos({ left: anchorLeft, top: anchorTop });
      }

      const lensRect = lensApertureRef.current.getBoundingClientRect();
      if (lensRect.width === 0 || lensRect.height === 0) {
        setLensMetrics(null);
        return;
      }

      const ox = currentOffsetRef.current.x;
      const oy = currentOffsetRef.current.y;

      setLensMetrics({
        cx: lensRect.left - heroRect.left - ox + lensRect.width / 2,
        cy: lensRect.top - heroRect.top - oy + lensRect.height / 2,
        r: Math.max(10, lensRect.width / 2 - 1),
        heroW: heroRect.width,
        heroH: heroRect.height,
      });
    };

    updateMetrics();
    const rafId = requestAnimationFrame(updateMetrics);
    window.addEventListener("resize", updateMetrics);

    let cancelled = false;
    if (typeof document !== "undefined" && document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (!cancelled) updateMetrics();
      });
    }

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(updateMetrics);
      if (heroRef.current) ro.observe(heroRef.current);
      if (lensApertureRef.current) ro.observe(lensApertureRef.current);
      if (focalWordRef.current) ro.observe(focalWordRef.current);
    }

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", updateMetrics);
      ro?.disconnect();
    };
  }, []);

  // Interactive spring-damped magnifying lens tracking + gentle idle float (60fps direct DOM transforms)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const prefersReducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    if (prefersReducedMotion) {
      isLensTrackingEnabledRef.current = false;
      return;
    }
    isLensTrackingEnabledRef.current = true;

    let rafId = 0;
    const SS_FACTOR = 3;

    const tick = (now: number) => {
      const metrics = lensMetricsRef.current;
      if (metrics) {
        const target = isHoveringHeroRef.current
          ? targetOffsetRef.current
          : {
              x: Math.cos(now * 0.0012) * 4,
              y: Math.sin(now * 0.0016) * 5,
            };

        const curr = currentOffsetRef.current;
        curr.x += (target.x - curr.x) * 0.14;
        curr.y += (target.y - curr.y) * 0.14;

        if (lensFrameRef.current) {
          lensFrameRef.current.style.transform = `translate3d(${curr.x.toFixed(2)}px, ${curr.y.toFixed(2)}px, 0)`;
        }
        if (lensDomeRef.current) {
          lensDomeRef.current.style.left = `${(metrics.cx + curr.x - metrics.r).toFixed(2)}px`;
          lensDomeRef.current.style.top = `${(metrics.cy + curr.y - metrics.r).toFixed(2)}px`;
        }
        if (lensContentRef.current) {
          const tx = -(metrics.cx + curr.x - metrics.r) * SS_FACTOR;
          const ty = -(metrics.cy + curr.y - metrics.r) * SS_FACTOR;
          lensContentRef.current.style.transform = `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px) scale(${SS_FACTOR})`;
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const setLensCursorVisibility = (hidden: boolean) => {
    if (typeof document === "undefined") return;
    const method = hidden ? "add" : "remove";
    document.documentElement.classList[method]("hero-lens-cursor-hidden");
    document.body.classList[method]("hero-lens-cursor-hidden");
    heroSectionRef.current?.classList[method]("hero-lens-cursor-hidden");
  };

  const handleHeroMouseMove = (e: React.MouseEvent<HTMLElement>) => {
    const metrics = lensMetricsRef.current;
    if (!heroRef.current || !metrics || !isLensTrackingEnabledRef.current)
      return;
    const heroRect = heroRef.current.getBoundingClientRect();
    const mx = e.clientX - heroRect.left;
    const my = e.clientY - heroRect.top;

    const padX = metrics.r * 0.3;
    const padY = metrics.r * 0.35;
    const minX = padX - metrics.cx;
    const maxX = metrics.heroW - padX - metrics.cx;
    const minY = padY - metrics.cy;
    const maxY = metrics.heroH - padY - metrics.cy;

    if (!isHoveringHeroRef.current) {
      isHoveringHeroRef.current = true;
      setLensCursorVisibility(true);
    }
    targetOffsetRef.current = {
      x: Math.max(minX, Math.min(maxX, mx - metrics.cx)),
      y: Math.max(minY, Math.min(maxY, my - metrics.cy)),
    };
  };

  const handleHeroMouseLeave = () => {
    isHoveringHeroRef.current = false;
    setLensCursorVisibility(false);
    targetOffsetRef.current = { x: 0, y: 0 };
  };

  useEffect(() => {
    const supabase = createClient();
    supabase.auth
      .getSession()
      .then(({ data: { session } }) => {
        setUser(session?.user ?? null);
      })
      .catch(() => {});

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  const scenario = SCENARIOS.find((s) => s.id === activeScenario) ?? SCENARIOS[0];
  const lensDiameter = lensMetrics ? Math.round(lensMetrics.r * 2) : 0;
  // 3x Vector Supersampling (9x SSAA) so zoomed glyphs are rasterized at 300% native vector resolution before SVG warping
  const SS = 3;
  const supersampledDiameter = lensDiameter * SS;
  // Exact peak pixel displacement corresponding to normalized [-0.5, 0.5] 8-bit map (k = 0.38, maxUnitDisp = 0.362887)
  const displacementScale = lensMetrics
    ? lensMetrics.r * SS * 0.38 * 0.362887 * 2
    : 0;

  return (
    <div
      data-landing-page="true"
      className="w-full max-w-none space-y-16 sm:space-y-24 lg:space-y-36 pt-4 sm:pt-8 pb-16 sm:pb-24"
    >
      {/* =========================================================================
          HERO SECTION: EDITORIAL LAYOUT WITH INTERACTIVE 3D CONVEX LENS ZOOM
         ========================================================================= */}
      <section
        ref={heroSectionRef}
        onMouseEnter={handleHeroMouseMove}
        onMouseMove={handleHeroMouseMove}
        onMouseLeave={handleHeroMouseLeave}
        className="relative pt-6 sm:pt-12 lg:pt-16 pb-8 sm:pb-16 text-left px-4 max-w-7xl mx-auto"
      >
        {/* Relative Editorial Container: The magnifying glass is anchored directly to this hero block */}
        <div
          ref={heroRef}
          className="animate-fade-slide-in motion-reduce:animate-none relative w-full"
        >
          {/* Layer 1: Base Interactive Content (100% Visible Outside Lens) */}
          <div className="relative z-0">
            <HeroContent user={user} focalWordRef={focalWordRef} />
          </div>

          {/* Layer 2: 3x Supersampled True Spherical Convex Zoom Inside the Lens Aperture (Hidden on Mobile) */}
          {lensMetrics && displacementMapUrl && lensDiameter > 0 && (
            <>
              <svg
                width="0"
                height="0"
                className="hidden md:block absolute pointer-events-none"
                aria-hidden="true"
              >
                <defs>
                  <filter
                    id="billlens-convex-zoom"
                    filterUnits="userSpaceOnUse"
                    primitiveUnits="userSpaceOnUse"
                    colorInterpolationFilters="sRGB"
                    x="0"
                    y="0"
                    width={supersampledDiameter}
                    height={supersampledDiameter}
                  >
                    <feImage
                      href={displacementMapUrl}
                      x="0"
                      y="0"
                      width={supersampledDiameter}
                      height={supersampledDiameter}
                      preserveAspectRatio="none"
                      result="convexMap"
                    />
                    <feDisplacementMap
                      in="SourceGraphic"
                      in2="convexMap"
                      scale={displacementScale}
                      xChannelSelector="R"
                      yChannelSelector="G"
                      result="displaced"
                    />
                    {/* Sub-pixel antialiasing pass in 3x supersampled space to eliminate nearest-neighbor stair-stepping */}
                    <feGaussianBlur
                      in="displaced"
                      stdDeviation="0.48"
                    />
                  </filter>
                </defs>
              </svg>

              <div
                ref={lensDomeRef}
                className="hidden md:block absolute rounded-full overflow-hidden pointer-events-none select-none z-10"
                style={{
                  left: `${lensMetrics.cx - lensMetrics.r}px`,
                  top: `${lensMetrics.cy - lensMetrics.r}px`,
                  width: `${lensDiameter}px`,
                  height: `${lensDiameter}px`,
                  backgroundColor: "#F8FAFC",
                  boxShadow:
                    "inset 0 0 22px rgba(148, 163, 184, 0.14), inset 0 3px 10px rgba(255, 255, 255, 0.85), inset 0 -5px 16px rgba(15, 23, 42, 0.16)",
                }}
                aria-hidden="true"
              >
                {/* 3x supersampled convex-warped viewport scaled down by 1/3 for crisp retina vector edges */}
                <div
                  className="relative overflow-hidden bg-[#F8FAFC]"
                  style={{
                    width: `${supersampledDiameter}px`,
                    height: `${supersampledDiameter}px`,
                    transform: `scale(${1 / SS})`,
                    transformOrigin: "0 0",
                    filter: "url(#billlens-convex-zoom)",
                    willChange: "filter, transform",
                  }}
                >
                  <div
                    ref={lensContentRef}
                    className="text-left"
                    style={{
                      width: `${lensMetrics.heroW}px`,
                      height: `${lensMetrics.heroH}px`,
                      transform: `translate(${-(lensMetrics.cx - lensMetrics.r) * SS}px, ${-(lensMetrics.cy - lensMetrics.r) * SS}px) scale(${SS})`,
                      transformOrigin: "0 0",
                    }}
                  >
                    <HeroContent user={user} isZoomed />
                  </div>
                </div>

                {/* Clear Optical Convex Glass Specular Glare & Subtle Spherical Shading */}
                <div
                  className="absolute inset-0 rounded-full pointer-events-none"
                  style={{
                    background:
                      "radial-gradient(circle at 34% 30%, rgba(255, 255, 255, 0.52) 0%, rgba(255, 255, 255, 0.08) 32%, rgba(241, 245, 249, 0.06) 62%, rgba(37, 99, 235, 0.04) 84%, rgba(15, 23, 42, 0.16) 100%)",
                    boxShadow:
                      "inset 0 0 18px rgba(37, 99, 235, 0.05), inset 0 3px 8px rgba(255, 255, 255, 0.78), inset 0 -5px 14px rgba(15, 23, 42, 0.14)",
                  }}
                />
              </div>
            </>
          )}

          {/* Layer 3: Interactive Magnifying Glass Anchored to Headline (Hidden on Mobile) */}
          <div
            ref={lensFrameRef}
            className="hidden md:block absolute w-[300px] h-[300px] lg:w-[336px] lg:h-[336px] pointer-events-none select-none z-20 will-change-transform"
            style={
              lensAnchorPos
                ? {
                    left: `${lensAnchorPos.left.toFixed(1)}px`,
                    top: `${lensAnchorPos.top.toFixed(1)}px`,
                  }
                : {
                    left: "520px",
                    top: "24px",
                    opacity: 0,
                  }
            }
          >
            {/* Invisible anchor marking the circular lens aperture */}
            <div
              ref={lensApertureRef}
              className="absolute rounded-full"
              style={{
                left: "4.6%",
                top: "14.9%",
                width: "44.4%",
                height: "44.4%",
              }}
            />

            {/* Physical Frame and Handle */}
            <div className="absolute inset-0 rotate-12 drop-shadow-xl opacity-95 transition-opacity">
              <Image
                src="/landing/magnifying-glass.png"
                alt=""
                fill
                priority
                unoptimized
                loading="eager"
                decoding="sync"
                sizes="(min-width: 1024px) 336px, 300px"
                className="object-contain"
              />
            </div>
          </div>
        </div>
      </section>

      {/* =========================================================================
          INTERACTIVE LENS: AUTOMATIC LIQUID GLASS LOOP (EVERY 5 SECONDS)
         ========================================================================= */}
      <section className="space-y-4 sm:space-y-8 px-0 sm:px-4 max-w-7xl mx-auto">
        <ScrollReveal direction="left" delay={50} className="text-center max-w-xl mx-auto space-y-1.5 sm:space-y-2">
          <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Interactive Inspection
          </span>
          <h2 className="text-xl sm:text-3xl font-extrabold tracking-[-0.03em] text-[#1E293B]">
            See what the lens reveals.
          </h2>
        </ScrollReveal>

        {/* Clean Editorial Underlined Scenario Tabs (Auto-centers active tab on cycle) */}
        <ScrollReveal direction="left" delay={100} className="flex justify-center max-w-full">
          <div
            ref={trackRef}
            role="tablist"
            aria-label="Inspection scenarios"
            className="relative flex sm:inline-flex items-center justify-start sm:justify-center gap-5 sm:gap-8 flex-nowrap overflow-x-auto scrollbar-none border-b border-slate-200/80 px-2 sm:px-4 select-none max-w-full"
          >
            {/* Sliding Blue Underline Indicator */}
            {pillRect && (
              <span
                aria-hidden="true"
                className="absolute bottom-0 h-0.5 bg-[#2563EB] rounded-full pointer-events-none transition-all duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
                style={{
                  left: `${pillRect.left}px`,
                  width: `${pillRect.width}px`,
                }}
              />
            )}

            {SCENARIOS.map((item) => {
              const isActive = item.id === activeScenario;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  ref={(el) => {
                    scenarioItemRefs.current[item.id] = el;
                  }}
                  onMouseEnter={() => setActiveScenario(item.id)}
                  onClick={() => setActiveScenario(item.id)}
                  className={`relative z-10 min-h-[44px] py-2.5 text-xs sm:text-sm font-bold tracking-tight whitespace-nowrap shrink-0 transition-colors duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] rounded-t-md ${
                    isActive
                      ? "text-[#2563EB]"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                >
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </ScrollReveal>

        {/* High-Contrast Inspection Stage with Staggered Content Animation & Scroll Reveal */}
        <ScrollReveal direction="left" delay={180} className="relative overflow-hidden bg-white/85 backdrop-blur-xl rounded-2xl sm:rounded-3xl border border-slate-200/90 shadow-soft p-4 sm:p-8 lg:p-12 transition-all">
          {/* Subtle neutral glass refraction sweep across card on scenario change */}
          <div
            key={`sheen-${activeScenario}`}
            aria-hidden="true"
            className="absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-slate-100/60 to-transparent animate-liquid-sheen pointer-events-none"
          />

          <div
            key={activeScenario}
            className="relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-8 lg:gap-12 items-center animate-liquid-stage"
          >
            {/* Left: The Billed Line Item with Staggered Element Reveal */}
            <div className="lg:col-span-7 space-y-3 sm:space-y-5">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 animate-content-1">
                <span className="text-[10px] sm:text-xs font-mono font-bold text-slate-900 border border-slate-300 bg-white px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-md shadow-2xs">
                  {scenario.citation}
                </span>
                <span className="inline-flex items-center gap-1.5 px-2 sm:px-3 py-0.5 sm:py-1 rounded-full text-[10px] sm:text-xs font-bold bg-[#1E293B] text-white">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#DC2626]" />
                  {scenario.tag}
                </span>
              </div>

              <div className="animate-content-2">
                <span className="text-[10px] sm:text-[11px] font-semibold text-slate-400 uppercase tracking-wider font-mono">
                  {scenario.category}
                </span>
                <h3 className="text-lg sm:text-2xl font-bold text-[#1E293B] mt-0.5 tracking-tight">
                  {scenario.item}
                </h3>
              </div>

              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed font-normal animate-content-3">
                {scenario.description}
              </p>

              <div className="pt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 sm:gap-6 text-[11px] sm:text-xs text-slate-600 border-t border-slate-200 animate-content-4">
                <div className="flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[#2563EB] shrink-0" />
                  <span>DOH Reference Index Verified</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[#2563EB] shrink-0" />
                  <span>PhilHealth Tariff Enforced</span>
                </div>
              </div>
            </div>

            {/* Right: High-Contrast Navy Financial Card with Slide/Scale Reveal */}
            <div className="lg:col-span-5 bg-[#0F172A] text-white rounded-2xl p-4 sm:p-7 lg:p-8 border border-slate-800 shadow-md space-y-3 sm:space-y-5 animate-financial-card">
              <div className="space-y-0.5 sm:space-y-1 animate-content-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block font-mono">
                  Hospital Stated Charge
                </span>
                <span className="text-lg sm:text-2xl font-bold text-slate-400 line-through font-mono tabular-nums block">
                  {formatPHP(scenario.originalPrice)}
                </span>
              </div>

              <div className="space-y-0.5 sm:space-y-1 pt-2.5 sm:pt-3 border-t border-slate-800 animate-content-3">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-300 block font-mono">
                  Lawful Adjusted Balance
                </span>
                <span className="text-2xl sm:text-4xl font-black text-white font-mono tabular-nums block">
                  {formatPHP(scenario.correctedPrice)}
                </span>
              </div>

              <div className="pt-3 sm:pt-4 border-t border-slate-800 flex items-center justify-between gap-2 animate-content-4">
                <span className="text-[11px] sm:text-sm font-bold text-slate-300 leading-tight">
                  Overcharge Prevented:
                </span>
                <span className="text-xs sm:text-lg font-black text-[#2563EB] font-mono tabular-nums bg-white px-3 py-1 rounded-full whitespace-nowrap shrink-0">
                  {`-${formatPHP(scenario.savings)}`}
                </span>
              </div>
            </div>
          </div>
        </ScrollReveal>
      </section>

      {/* =========================================================================
          SCROLL-REACTIVE VECTOR BACKDROP BAND: REALITY + PROCESS + STATUTES
         ========================================================================= */}
      <ScrollVectorBackdrop>
      {/* =========================================================================
          THE REALITY: EDITORIAL SPLIT (CLEAN, NO BILL PILE)
         ========================================================================= */}
      <section className="border-t border-slate-300 pt-10 sm:pt-24 lg:pt-32 px-4 max-w-7xl mx-auto">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-16">
          {/* Left Column: Bold statement with scroll entrance */}
          <ScrollReveal direction="left" delay={50} className="lg:col-span-5 space-y-3 sm:space-y-4">
            <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-[#DC2626]">
              Philippine Healthcare Reality
            </span>
            <h2 className="text-2xl sm:text-4xl font-extrabold tracking-[-0.03em] text-[#1E293B] leading-tight">
              Most families pay whatever the cashier asks at discharge.
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed font-normal">
              Hospital billing in the Philippines is hurried and opaque. Facing discharge bottlenecks, patients unknowingly absorb charges that are already legally covered.
            </p>
          </ScrollReveal>

          {/* Right Column: 3 Open Numbered Principles with Staggered Scroll Entrance */}
          <div className="lg:col-span-7 space-y-6 sm:space-y-8 divide-y divide-slate-200">
            <ScrollReveal direction="up" delay={150} className="pt-0 space-y-1.5 sm:space-y-2">
              <span className="text-[11px] sm:text-xs font-mono font-bold text-slate-400">01 / UNBUNDLING</span>
              <h3 className="text-base sm:text-lg font-bold text-slate-900">
                Supplies already inside your Case Rate
              </h3>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed font-normal">
                PhilHealth All-Case-Rates explicitly bundle operating room instruments, routine medications, and standard supplies into the tariff. Accredited hospitals cannot bill patients out-of-pocket for them.
              </p>
            </ScrollReveal>

            <ScrollReveal direction="up" delay={280} className="pt-6 sm:pt-8 space-y-1.5 sm:space-y-2">
              <span className="text-[11px] sm:text-xs font-mono font-bold text-slate-400">02 / SEQUENCE</span>
              <h3 className="text-base sm:text-lg font-bold text-slate-900">
                Statutory deductions must come first
              </h3>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed font-normal">
                Per RA 9994, RA 10754, and PhilHealth Advisory 2023-0036, the 12% VAT exemption and 20% discount apply BEFORE PhilHealth deductions. Reversing this sequence shrinks your statutory privilege.
              </p>
            </ScrollReveal>

            <ScrollReveal direction="up" delay={400} className="pt-6 sm:pt-8 space-y-1.5 sm:space-y-2">
              <span className="text-[11px] sm:text-xs font-mono font-bold text-slate-400">03 / TARIFFS</span>
              <h3 className="text-base sm:text-lg font-bold text-slate-900">
                Obsolete benefit thresholds
              </h3>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed font-normal">
                Circular 2024-0037+ increased case rate caps by up to 50%. BillLens PH verifies your statement uses the latest active tariff, recovering thousands in under-deductions.
              </p>
            </ScrollReveal>
          </div>
        </div>
      </section>

      {/* =========================================================================
          THE PROCESS: CLEAN 3-STEP FLOW (NO CLIPBOARD)
         ========================================================================= */}
      <section className="space-y-8 sm:space-y-12 max-w-7xl mx-auto px-4">
        <ScrollReveal direction="up" delay={50} className="text-center max-w-xl mx-auto space-y-1.5 sm:space-y-2">
          <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-slate-400">
            How It Works
          </span>
          <h2 className="text-xl sm:text-3xl font-extrabold tracking-[-0.03em] text-[#1E293B]">
            Three steps to financial clarity.
          </h2>
        </ScrollReveal>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 sm:gap-12 text-center md:text-left">
          {/* Step 1 */}
          <ScrollReveal direction="up" delay={120} className="space-y-2 sm:space-y-3">
            <span className="text-2xl sm:text-3xl font-black font-mono text-slate-900 block">01</span>
            <h3 className="text-sm sm:text-base font-bold text-slate-900">Snap Your Statement</h3>
            <p className="text-xs text-slate-600 leading-relaxed font-normal">
              Take photos of your hospital Itemized Statement of Account (ISA) or upload a PDF. We calibrate and extract every single line.
            </p>
          </ScrollReveal>

          {/* Step 2 */}
          <ScrollReveal direction="up" delay={240} className="space-y-2 sm:space-y-3">
            <span className="text-2xl sm:text-3xl font-black font-mono text-[#2563EB] block">02</span>
            <h3 className="text-sm sm:text-base font-bold text-slate-900">Cross-Check the Law</h3>
            <p className="text-xs text-slate-600 leading-relaxed font-normal">
              Every item is tested against 8,900+ PhilHealth case rates, DOH Drug Price References, and statutory tax rules.
            </p>
          </ScrollReveal>

          {/* Step 3 */}
          <ScrollReveal direction="up" delay={360} className="space-y-2 sm:space-y-3">
            <span className="text-2xl sm:text-3xl font-black font-mono text-slate-900 block">03</span>
            <h3 className="text-sm sm:text-base font-bold text-slate-900">Settle with Confidence</h3>
            <p className="text-xs text-slate-600 leading-relaxed font-normal">
              Print a formal A4 Negotiation Brief to present directly to the billing counter or Malasakit Center social worker.
            </p>
          </ScrollReveal>
        </div>
      </section>

      {/* =========================================================================
          STATUTORY PROTECTIONS: UNIFIED ARCHITECTURAL BADGES (NO PASTELS)
         ========================================================================= */}
      <section className="border-t border-slate-300 pt-10 sm:pt-20 space-y-6 sm:space-y-8 px-4 max-w-7xl mx-auto">
        <ScrollReveal direction="up" delay={50} className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 sm:gap-4">
          <div className="space-y-1 sm:space-y-2">
            <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-slate-400">
              Philippine Legal Basis
            </span>
            <h2 className="text-xl sm:text-3xl font-extrabold tracking-[-0.03em] text-[#1E293B]">
              The statutes protecting you.
            </h2>
          </div>
          <p className="text-xs text-slate-500 max-w-sm">
            Every audit determination references published republic acts and government circulars.
          </p>
        </ScrollReveal>

        <div className="divide-y divide-slate-200">
          {STATUTES.map((item, idx) => (
            <ScrollReveal
              key={item.code}
              direction="up"
              delay={60 * (idx + 1)}
              className="py-3.5 sm:py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-2"
            >
              <div className="flex items-center gap-2.5 sm:gap-3 flex-wrap">
                <span className="font-mono text-[11px] sm:text-xs font-bold text-slate-900 bg-white border border-slate-300 px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-md shrink-0 shadow-2xs">
                  {item.code}
                </span>
                <span className="text-xs sm:text-sm font-bold text-slate-900">{item.title}</span>
              </div>
              <span className="text-[11px] sm:text-xs text-slate-600 sm:text-right">{item.summary}</span>
            </ScrollReveal>
          ))}
        </div>
      </section>
      </ScrollVectorBackdrop>

      {/* =========================================================================
          FAQ ACCORDION: MINIMALIST & SPACIOUS (ANCHORED BOTTOM LINE - ZERO LAYOUT SHIFT)
         ========================================================================= */}
      <section className="border-t border-slate-300 pt-10 sm:pt-20 space-y-6 sm:space-y-8 px-4 max-w-3xl mx-auto">
        <ScrollReveal direction="up" delay={50} className="text-center space-y-1.5 sm:space-y-2">
          <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-slate-400">
            Clear Answers
          </span>
          <h2 className="text-xl sm:text-3xl font-extrabold tracking-[-0.03em] text-[#1E293B]">
            Frequently asked questions.
          </h2>
        </ScrollReveal>

        {/* Anchored height container: prevents bottom line and downstream CTA from moving when items expand/collapse */}
        <ScrollReveal
          direction="up"
          delay={150}
          className="min-h-[410px] sm:min-h-[285px] flex flex-col justify-start"
        >
          <div className="divide-y divide-slate-200">
            {FAQS.map((faq, i) => {
              const isOpen = openFaq === i;
              return (
                <div
                  key={i}
                  className="py-3 sm:py-4 cursor-pointer"
                  onMouseEnter={() => setOpenFaq(i)}
                >
                  <button
                    type="button"
                    onClick={() => setOpenFaq(isOpen ? null : i)}
                    className="w-full flex items-center justify-between text-left gap-3 sm:gap-4 cursor-pointer group"
                  >
                    <h3
                      className={`text-sm sm:text-base font-bold transition-colors ${
                        isOpen
                          ? "text-[#2563EB]"
                          : "text-slate-900 group-hover:text-[#2563EB]"
                      }`}
                    >
                      {faq.q}
                    </h3>
                    <span
                      className={`transition-colors shrink-0 ${
                        isOpen
                          ? "text-[#2563EB]"
                          : "text-slate-400 group-hover:text-slate-700"
                      }`}
                    >
                      {isOpen ? <ChevronUp className="w-4 h-4 sm:w-5 sm:h-5" /> : <ChevronDown className="w-4 h-4 sm:w-5 sm:h-5" />}
                    </span>
                  </button>

                  <div
                    className={`grid transition-all duration-300 ease-out ${
                      isOpen
                        ? "grid-rows-[1fr] opacity-100 mt-2 sm:mt-2.5"
                        : "grid-rows-[0fr] opacity-0 mt-0"
                    }`}
                  >
                    <div className="overflow-hidden">
                      <p className="text-xs sm:text-sm text-slate-600 leading-relaxed font-normal">
                        {faq.a}
                      </p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </ScrollReveal>
      </section>

      {/* =========================================================================
          CLOSING CTA SECTION: STANDALONE SECTION WITH STABLE ANCHOR
         ========================================================================= */}
      <section className="!mt-3 sm:!mt-5 border-t border-slate-300 pt-10 sm:pt-20 pb-10 sm:pb-4 px-4 max-w-3xl mx-auto">
        <ScrollReveal
          direction="up"
          delay={80}
          className="bg-white rounded-2xl sm:rounded-3xl border border-slate-300 shadow-soft py-10 sm:py-20 px-4 sm:px-12 text-center space-y-4 sm:space-y-6 w-full"
        >
          <h2 className="text-2xl sm:text-4xl font-extrabold tracking-[-0.03em] text-[#1E293B] leading-tight">
            Never overpay a hospital bill again.
          </h2>
          <p className="text-xs sm:text-sm text-slate-600 max-w-lg mx-auto font-normal leading-relaxed">
            Audit your Statement of Account in less than two minutes. Know your rights before you sign or settle.
          </p>
          <div className="pt-1 sm:pt-2 flex flex-col sm:flex-row items-center justify-center gap-2.5 sm:gap-3">
            <Link href="/scanner" className="w-full sm:w-auto">
              <Button
                size="md"
                className="w-full sm:w-auto px-6 sm:px-7 py-2.5 sm:py-3 bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-bold rounded-full text-xs sm:text-sm h-11 sm:h-12 shadow-soft gap-2"
              >
                <span>Audit a Statement Now</span>
                <ArrowRight className="w-4 h-4 ml-0.5" />
              </Button>
            </Link>
            <Link href="/rates" className="w-full sm:w-auto">
              <Button
                variant="outline"
                size="md"
                className="w-full sm:w-auto px-5 sm:px-6 py-2.5 sm:py-3 bg-white text-slate-800 border-slate-300 hover:bg-slate-50 font-bold rounded-full text-xs sm:text-sm h-11 sm:h-12 shadow-2xs"
              >
                <span>Explore Rates Directory</span>
              </Button>
            </Link>
          </div>
        </ScrollReveal>
      </section>

      {/* =========================================================================
          SPACIOUS FOOTER: UNIFIED SLATE & CHARCOAL PALETTE (MINIMAL ANIMATION)
         ========================================================================= */}
      <ScrollReveal direction="minimal" minimal delay={0} className="px-4 max-w-7xl mx-auto">
        <footer className="border-t border-slate-300 pt-8 sm:pt-12 pb-24 sm:pb-12 space-y-8 sm:space-y-10">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 sm:gap-8 text-xs text-slate-500">
            <div className="space-y-2.5 sm:space-y-3">
              <div className="flex items-center">
                <Image
                  src="/logo-wordmark.png"
                  alt="BillLens PH"
                  width={102}
                  height={40}
                  className="h-6 sm:h-7 w-auto object-contain"
                  style={{ width: "auto" }}
                />
              </div>
              <p className="leading-relaxed">
                Civic technology for Philippine medical billing transparency, statutory deduction verification, and patient financial advocacy.
              </p>
            </div>

            <div className="space-y-2">
              <span className="font-bold text-slate-900 block">Tools</span>
              <ul className="space-y-1.5">
                <li>
                  <Link href="/scanner" className="hover:text-[#2563EB] transition-colors">
                    Fast ISA Scanner
                  </Link>
                </li>
                <li>
                  <Link href="/rates" className="hover:text-[#2563EB] transition-colors">
                    PhilHealth ACR Directory
                  </Link>
                </li>
                <li>
                  <Link href="/audits" className="hover:text-[#2563EB] transition-colors">
                    Document Archive
                  </Link>
                </li>
                <li>
                  <Link href="/chatbot" className="hover:text-[#2563EB] transition-colors">
                    AI Billing Chatbot
                  </Link>
                </li>
              </ul>
            </div>

            <div className="space-y-2">
              <span className="font-bold text-slate-900 block">Official Portals</span>
              <ul className="space-y-1.5">
                <li>
                  <a
                    href="https://memberinquiry.philhealth.gov.ph"
                    target="_blank"
                    rel="noreferrer"
                    className="hover:text-[#2563EB] transition-colors inline-flex items-center gap-1"
                  >
                    <span>PhilHealth Member Portal</span>
                    <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                </li>
                <li>
                  <a
                    href="https://doh.gov.ph"
                    target="_blank"
                    rel="noreferrer"
                    className="hover:text-[#2563EB] transition-colors inline-flex items-center gap-1"
                  >
                    <span>Department of Health</span>
                    <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                </li>
                <li>
                  <a
                    href="https://ncsc.gov.ph"
                    target="_blank"
                    rel="noreferrer"
                    className="hover:text-[#2563EB] transition-colors inline-flex items-center gap-1"
                  >
                    <span>Senior Commission (NCSC)</span>
                    <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                </li>
              </ul>
            </div>

            <div className="space-y-2">
              <span className="font-bold text-slate-900 block">Compliance</span>
              <p className="leading-relaxed">
                Republic Act 10173 (Data Privacy Act of 2012) compliant. Independent civic platform not affiliated with PhilHealth or DOH.
              </p>
            </div>
          </div>

          <div className="border-t border-slate-200 pt-4 sm:pt-6 flex flex-col sm:flex-row items-center justify-between gap-2 text-[11px] text-slate-400 text-center sm:text-left">
            <span>© 2026 BillLens PH. Built for the Filipino People.</span>
            <span>Advisory determinations based on official published Philippine statutory rules.</span>
          </div>
        </footer>
      </ScrollReveal>
    </div>
  );
}