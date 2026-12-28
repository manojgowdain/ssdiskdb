import type { ReactNode } from "react";
import Link from "@docusaurus/Link";
import styles from "./CardGrid.module.css";

type Card = { title: string; to: string; text: string };

/** Links to other pages as a grid that becomes one column on a phone. */
export default function CardGrid({ cards }: { cards: Card[] }): ReactNode {
  return (
    <ul className={styles.grid}>
      {cards.map(({ title, to, text }) => (
        <li key={to} className={styles.card}>
          <Link to={to}>{title}</Link>
          <p>{text}</p>
        </li>
      ))}
    </ul>
  );
}
